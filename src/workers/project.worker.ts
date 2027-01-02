import type { Locale } from '../i18n/messages';
import {
  computePlateExportShifts,
  computePlateSourceUsage,
  flattenPlateGeometry,
  loadModelScene,
  type FlattenedPlate,
  type ModelScene,
} from '../lib/modelGeometry';
import { parseProject, ThreeMfError, type ParsedProject } from '../lib/threeMf';

interface LoadRequest {
  id: number;
  type: 'load';
  bytes: Uint8Array;
  fileName: string;
  locale: Locale;
}

interface UsageRequest {
  id: number;
  type: 'usage';
}

interface FlattenRequest {
  id: number;
  type: 'flatten';
  plateId: number | null;
  limit: number;
}

interface ShiftsRequest {
  id: number;
  type: 'shifts';
  plateIds?: number[];
}

type WorkerRequest = LoadRequest | UsageRequest | FlattenRequest | ShiftsRequest;

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

let scene: ModelScene | null = null;
let projectStub: ParsedProject | null = null;

function serializeError(error: unknown): { code: string | null; message: string } {
  if (error instanceof ThreeMfError) return { code: error.code, message: error.message };
  return { code: null, message: error instanceof Error ? error.message : String(error) };
}

function transferableFlattened(flattened: FlattenedPlate): { flattened: FlattenedPlate; transfer: Transferable[] } {
  let positions = flattened.positions;
  let extruders = flattened.extruders;
  const transfer: Transferable[] = [];
  if (positions.byteOffset === 0 && positions.byteLength === positions.buffer.byteLength) {
    transfer.push(positions.buffer as ArrayBuffer);
  } else {
    positions = positions.slice();
  }
  if (extruders.byteOffset === 0 && extruders.byteLength === extruders.buffer.byteLength) {
    transfer.push(extruders.buffer as ArrayBuffer);
  } else {
    extruders = extruders.slice();
  }
  return { flattened: { ...flattened, positions, extruders }, transfer };
}

scope.onmessage = (event) => {
  const message = event.data;
  try {
    if (message.type === 'load') {
      const parsed = parseProject(message.bytes, message.fileName, message.locale);
      scene = null;
      try {
        scene = loadModelScene(parsed);
      } catch {
        scene = null;
      }
      projectStub = { plates: parsed.plates } as ParsedProject;
      const transferSet = new Set<ArrayBuffer>();
      for (const [path, data] of Object.entries(parsed.entries)) {
        if (data.byteOffset === 0 && data.byteLength === data.buffer.byteLength) {
          transferSet.add(data.buffer as ArrayBuffer);
        } else {
          const copy = data.slice();
          parsed.entries[path] = copy;
          transferSet.add(copy.buffer as ArrayBuffer);
        }
      }
      scope.postMessage({ id: message.id, ok: true, result: { project: parsed, hasScene: scene !== null } }, [
        ...transferSet,
      ]);
      return;
    }
    if (message.type === 'usage') {
      if (!scene || !projectStub) {
        scope.postMessage({ id: message.id, ok: true, result: { available: false, usage: [] } });
        return;
      }
      const usage = computePlateSourceUsage(scene, projectStub);
      scope.postMessage({
        id: message.id,
        ok: true,
        result: {
          available: true,
          usage: [...usage.entries()].map(([plateId, filaments]) => [plateId, [...filaments]]),
        },
      });
      return;
    }
    if (message.type === 'flatten') {
      if (!scene || !projectStub) {
        scope.postMessage({ id: message.id, ok: true, result: { available: false, flattened: null } });
        return;
      }
      const flattened = flattenPlateGeometry(scene, projectStub, message.plateId, message.limit);
      const prepared = transferableFlattened(flattened);
      scope.postMessage(
        { id: message.id, ok: true, result: { available: true, flattened: prepared.flattened } },
        prepared.transfer,
      );
      return;
    }
    if (message.type === 'shifts') {
      if (!scene || !projectStub) {
        scope.postMessage({ id: message.id, ok: true, result: { available: false, shifts: [] } });
        return;
      }
      const shifts = computePlateExportShifts(scene, projectStub, message.plateIds);
      scope.postMessage({ id: message.id, ok: true, result: { available: true, shifts: [...shifts.entries()] } });
    }
  } catch (error) {
    scope.postMessage({ id: message.id, ok: false, error: serializeError(error) });
  }
};
