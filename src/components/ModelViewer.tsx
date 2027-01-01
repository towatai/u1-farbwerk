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

interface SavedView {
  key: string | number;
  position: [number, number, number];
  target: [number, number, number];
}

export function ModelViewer({ data, resetKey }: Props) {
  const { t } = useI18n();
  const mountRef = useRef<HTMLDivElement>(null);
  const resetRef = useRef<(() => void) | null>(null);
  // Re-colouring the model rebuilds the mesh. Keep the camera where the user
  // left it; only a different plate or an explicit reset restores the default view.
  const viewRef = useRef<SavedView | null>(null);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount || !data) {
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
    renderer.domElement.setAttribute('aria-label', t('viewer.canvasAria'));
    renderer.domElement.setAttribute('role', 'img');
    mount.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, 1, 0.5, 4000);
    camera.up.set(0, 0, 1);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.085;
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
    scene.add(makeBed());

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
    geometry.computeVertexNormals();
    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.66,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geometry, material);
    scene.add(mesh);

    const center = data.bbox
      ? new THREE.Vector3(
          (data.bbox.min[0] + data.bbox.max[0]) / 2,
          (data.bbox.min[1] + data.bbox.max[1]) / 2,
          (data.bbox.min[2] + data.bbox.max[2]) / 2,
        )
      : new THREE.Vector3(U1_BED.centerX, U1_BED.centerY, 20);
    const bedCenter = new THREE.Vector3(U1_BED.centerX, U1_BED.centerY, 20);
    const target = center.clone().lerp(bedCenter, 0.36);
    target.z = data.bbox ? Math.max(6, (data.bbox.min[2] + data.bbox.max[2]) / 2) : 20;

    const frame = () => {
      const aspect = Math.max(0.4, mount.clientWidth / Math.max(1, mount.clientHeight));
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
      const span = data.bbox
        ? Math.max(
            data.bbox.max[0] - data.bbox.min[0],
            data.bbox.max[1] - data.bbox.min[1],
            data.bbox.max[2] - data.bbox.min[2],
            46,
          )
        : 160;
      const fit = Math.max(span * 1.95, 125);
      if (camera.aspect < 1) {
        camera.position.set(target.x + fit * 0.72, target.y - fit * 0.95, target.z + fit * 0.74);
      } else {
        camera.position.set(target.x + fit * 0.58, target.y - fit * 0.88, target.z + fit * 0.68);
      }
      controls.target.copy(target);
      controls.update();
    };

    const render = () => renderer.render(scene, camera);
    const onControls = () => render();
    controls.addEventListener('change', onControls);
    resetRef.current = () => {
      frame();
      render();
    };

    const savedView = viewRef.current;
    const keepView = savedView !== null && savedView.key === resetKey;
    if (keepView) {
      camera.position.set(...savedView.position);
      controls.target.set(...savedView.target);
      camera.aspect = Math.max(0.4, mount.clientWidth / Math.max(1, mount.clientHeight));
      camera.updateProjectionMatrix();
      controls.update();
    }

    const resize = () => {
      const width = Math.max(1, mount.clientWidth);
      const height = Math.max(1, mount.clientHeight);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      render();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(mount);
    let raf = 0;
    const loop = () => {
      controls.update();
      raf = requestAnimationFrame(loop);
    };
    if (!keepView) frame();
    resize();
    raf = requestAnimationFrame(loop);

    return () => {
      viewRef.current = {
        key: resetKey,
        position: camera.position.toArray() as [number, number, number],
        target: controls.target.toArray() as [number, number, number],
      };
      cancelAnimationFrame(raf);
      observer.disconnect();
      controls.removeEventListener('change', onControls);
      controls.dispose();
      geometry.dispose();
      material.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      resetRef.current = null;
    };
  }, [data, resetKey, t]);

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
