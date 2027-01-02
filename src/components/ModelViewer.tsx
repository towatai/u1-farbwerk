import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RotateCcw } from 'lucide-react';
import { useI18n } from '../i18n';
import type { PlateRenderData } from '../lib/modelGeometry';
import { U1_BED } from '../lib/threeMf';

interface Props {
  data: PlateRenderData | null;
  resetKey: string | number;
}

function makeBed(): THREE.Group {
  const group = new THREE.Group();
  const w = U1_BED.width;
  const d = U1_BED.depth;
  const bedMaterial = new THREE.MeshStandardMaterial({
    color: 0xe5dfd4,
    roughness: 0.95,
    metalness: 0,
    transparent: true,
    opacity: 0.9,
  });
  const bed = new THREE.Mesh(new THREE.BoxGeometry(w, d, 1.6), bedMaterial);
  bed.position.set(U1_BED.centerX, U1_BED.centerY, -0.85);
  group.add(bed);

  const points: number[] = [];
  for (let x = 10; x < w; x += 10) {
    points.push(U1_BED.centerX - w / 2 + x, U1_BED.centerY - d / 2, 0.06, U1_BED.centerX - w / 2 + x, U1_BED.centerY + d / 2, 0.06);
  }
  for (let y = 10; y < d; y += 10) {
    points.push(U1_BED.centerX - w / 2, U1_BED.centerY - d / 2 + y, 0.06, U1_BED.centerX + w / 2, U1_BED.centerY - d / 2 + y, 0.06);
  }
  const gridGeometry = new THREE.BufferGeometry();
  gridGeometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  const grid = new THREE.LineSegments(
    gridGeometry,
    new THREE.LineBasicMaterial({ color: 0xcac2b4, transparent: true, opacity: 0.62 }),
  );
  group.add(grid);

  const edgePoints = [
    U1_BED.centerX - w / 2, U1_BED.centerY - d / 2, 0.08,
    U1_BED.centerX + w / 2, U1_BED.centerY - d / 2, 0.08,
    U1_BED.centerX + w / 2, U1_BED.centerY - d / 2, 0.08,
    U1_BED.centerX + w / 2, U1_BED.centerY + d / 2, 0.08,
    U1_BED.centerX + w / 2, U1_BED.centerY + d / 2, 0.08,
    U1_BED.centerX - w / 2, U1_BED.centerY + d / 2, 0.08,
    U1_BED.centerX - w / 2, U1_BED.centerY + d / 2, 0.08,
    U1_BED.centerX - w / 2, U1_BED.centerY - d / 2, 0.08,
  ];
  const edgeGeometry = new THREE.BufferGeometry();
  edgeGeometry.setAttribute('position', new THREE.Float32BufferAttribute(edgePoints, 3));
  group.add(new THREE.LineSegments(edgeGeometry, new THREE.LineBasicMaterial({ color: 0x8f887c })));
  return group;
}

function disposeObject(root: THREE.Object3D): void {
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const material = (mesh as unknown as { material?: THREE.Material | THREE.Material[] }).material;
    if (Array.isArray(material)) material.forEach((entry) => entry.dispose());
    else if (material) material.dispose();
  });
}

interface SavedView {
  key: string | number;
  position: [number, number, number];
  target: [number, number, number];
}

interface ViewerRuntime {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  mount: HTMLDivElement;
  observer: ResizeObserver;
  mesh: THREE.Mesh | null;
  geometry: THREE.BufferGeometry | null;
  material: THREE.MeshStandardMaterial;
  lastPositions: Float32Array | null;
  renderRequested: boolean;
  raf: number;
}

export function ModelViewer({ data, resetKey }: Props) {
  const { t } = useI18n();
  const tRef = useRef(t);
  tRef.current = t;
  const mountRef = useRef<HTMLDivElement>(null);
  const runtimeRef = useRef<ViewerRuntime | null>(null);
  const resetRef = useRef<(() => void) | null>(null);
  const viewRef = useRef<SavedView | null>(null);
  const dataRef = useRef<PlateRenderData | null>(data);
  dataRef.current = data;
  const resetKeyRef = useRef<string | number>(resetKey);
  resetKeyRef.current = resetKey;
  const lastKeyRef = useRef<string | number>(resetKey);
  const hasData = Boolean(data);

  // Create the WebGL renderer/scene once per mounted viewer, not on every recolour.
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount || !hasData) {
      resetRef.current = null;
      return;
    }
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      resetRef.current = null;
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.domElement.className = 'viewer-canvas';
    renderer.domElement.setAttribute('aria-label', tRef.current('viewer.canvasAria'));
    renderer.domElement.setAttribute('role', 'img');
    mount.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, 1, 0.5, 4000);
    camera.up.set(0, 0, 1);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = false;
    controls.minDistance = 40;
    controls.maxDistance = 1700;
    controls.maxPolarAngle = Math.PI * 0.49;

    scene.add(new THREE.HemisphereLight(0xfff8ee, 0x4e4942, 2.1));
    const key = new THREE.DirectionalLight(0xffffff, 2.5);
    key.position.set(-90, -170, 300);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xffe3c4, 0.9);
    fill.position.set(260, 150, 120);
    scene.add(fill);
    const bed = makeBed();
    scene.add(bed);

    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.66,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });

    const runtime: ViewerRuntime = {
      renderer,
      scene,
      camera,
      controls,
      mount,
      observer: null as unknown as ResizeObserver,
      mesh: null,
      geometry: null,
      material,
      lastPositions: null,
      renderRequested: false,
      raf: 0,
    };
    runtimeRef.current = runtime;

    const render = () => {
      runtime.renderRequested = false;
      renderer.render(scene, camera);
    };
    const requestRender = () => {
      if (runtime.renderRequested) return;
      runtime.renderRequested = true;
      runtime.raf = requestAnimationFrame(render);
    };
    const onControlsChange = () => {
      requestRender();
      viewRef.current = {
        key: lastKeyRef.current,
        position: camera.position.toArray() as [number, number, number],
        target: controls.target.toArray() as [number, number, number],
      };
    };
    controls.addEventListener('change', onControlsChange);

    const frame = (fitData: PlateRenderData | null) => {
      const bbox = fitData?.bbox;
      const center = bbox
        ? new THREE.Vector3(
            (bbox.min[0] + bbox.max[0]) / 2,
            (bbox.min[1] + bbox.max[1]) / 2,
            (bbox.min[2] + bbox.max[2]) / 2,
          )
        : new THREE.Vector3(U1_BED.centerX, U1_BED.centerY, 20);
      const bedCenter = new THREE.Vector3(U1_BED.centerX, U1_BED.centerY, 20);
      const target = center.clone().lerp(bedCenter, 0.36);
      target.z = bbox ? Math.max(6, (bbox.min[2] + bbox.max[2]) / 2) : 20;
      const aspect = Math.max(0.4, mount.clientWidth / Math.max(1, mount.clientHeight));
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
      const span = bbox
        ? Math.max(
            bbox.max[0] - bbox.min[0],
            bbox.max[1] - bbox.min[1],
            bbox.max[2] - bbox.min[2],
            46,
          )
        : 160;
      const fit = Math.max(span * 1.95, 125);
      if (aspect < 1) {
        camera.position.set(target.x + fit * 0.72, target.y - fit * 0.95, target.z + fit * 0.74);
      } else {
        camera.position.set(target.x + fit * 0.58, target.y - fit * 0.88, target.z + fit * 0.68);
      }
      controls.target.copy(target);
      controls.update();
      requestRender();
    };

    resetRef.current = () => {
      frame(dataRef.current);
      render();
    };

    const resize = () => {
      const width = Math.max(1, mount.clientWidth);
      const height = Math.max(1, mount.clientHeight);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      requestRender();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(mount);
    runtime.observer = observer;

    // Put the initial camera in place; the data effect fills in the geometry.
    frame(dataRef.current);
    resize();
    lastKeyRef.current = resetKeyRef.current;
    render();

    return () => {
      cancelAnimationFrame(runtime.raf);
      controls.removeEventListener('change', onControlsChange);
      observer.disconnect();
      controls.dispose();
      if (runtime.geometry) runtime.geometry.dispose();
      material.dispose();
      disposeObject(bed);
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
      runtimeRef.current = null;
      resetRef.current = null;
    };
  }, [hasData]);

  // Update geometry or only the colour attribute on data changes.
  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!runtime || !data) return;
    const { scene, camera, controls, renderer, material } = runtime;
    const requestRender = () => {
      if (runtime.renderRequested) return;
      runtime.renderRequested = true;
      runtime.raf = requestAnimationFrame(() => {
        runtime.renderRequested = false;
        renderer.render(scene, camera);
      });
    };

    if (runtime.mesh && runtime.lastPositions === data.positions && runtime.geometry) {
      const existing = runtime.geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
      if (existing && (existing.array as Float32Array).length === data.colors.length) {
        (existing.array as Float32Array).set(data.colors);
        existing.needsUpdate = true;
      } else {
        runtime.geometry.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
      }
    } else {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
      geometry.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
      geometry.computeVertexNormals();
      if (runtime.mesh && runtime.geometry) {
        runtime.geometry.dispose();
        runtime.mesh.geometry = geometry;
      } else {
        const mesh = new THREE.Mesh(geometry, material);
        runtime.mesh = mesh;
        scene.add(mesh);
      }
      runtime.geometry = geometry;
      runtime.lastPositions = data.positions;
    }

    if (lastKeyRef.current !== resetKey) {
      lastKeyRef.current = resetKey;
      const savedView = viewRef.current;
      if (savedView && savedView.key === resetKey) {
        camera.position.set(...savedView.position);
        controls.target.set(...savedView.target);
        camera.aspect = Math.max(0.4, runtime.mount.clientWidth / Math.max(1, runtime.mount.clientHeight));
        camera.updateProjectionMatrix();
        controls.update();
      } else {
        resetRef.current?.();
      }
    }
    requestRender();
  }, [data, resetKey]);

  useEffect(() => {
    const runtime = runtimeRef.current;
    if (runtime) runtime.renderer.domElement.setAttribute('aria-label', t('viewer.canvasAria'));
  }, [t]);

  return (
    <div className="viewer-shell">
      <div ref={mountRef} className="viewer-mount" />
      {data ? (
        <>
          <button
            type="button"
            className="viewer-reset"
            onClick={() => resetRef.current?.()}
            aria-label={t('viewer.resetView')}
            title={t('viewer.resetView')}
          >
            <RotateCcw size={15} aria-hidden="true" />
            <span>{t('viewer.resetView')}</span>
          </button>
          <p className="viewer-hint" aria-hidden="true">
            {t('viewer.hint')}
          </p>
          {data.truncated ? <p className="viewer-notice">{t('viewer.truncated')}</p> : null}
        </>
      ) : (
        <div className="viewer-fallback">
          <p>{t('viewer.fallbackTitle')}</p>
          <p>{t('viewer.fallbackBody')}</p>
        </div>
      )}
    </div>
  );
}
