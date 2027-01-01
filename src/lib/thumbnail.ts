import * as THREE from 'three';
import type { PlateRenderData } from './modelGeometry';

export interface PlateThumbnail {
  light: Uint8Array;
  dark?: Uint8Array;
}

/**
 * Renders a small project thumbnail with the browser's WebGL. Returns null
 * when WebGL is unavailable; the 3MF is still valid without one.
 */
export async function renderPlateThumbnail(data: PlateRenderData, size = 512): Promise<PlateThumbnail | null> {
  if (!data.positions.length) return null;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  let renderer: THREE.WebGLRenderer | null = null;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, preserveDrawingBuffer: true });
  } catch {
    return null;
  }
  try {
    renderer.setPixelRatio(1);
    renderer.setSize(size, size, false);
    renderer.setClearColor('#ECE7DD', 1);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 5000);
    camera.up.set(0, 0, 1);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
    geometry.computeVertexNormals();
    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.68,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });
    scene.add(new THREE.Mesh(geometry, material));
    scene.add(new THREE.HemisphereLight(0xfff8ee, 0x57534c, 2.1));
    const key = new THREE.DirectionalLight(0xffffff, 2.6);
    key.position.set(-80, -140, 220);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xffe6c8, 1.0);
    fill.position.set(160, 90, 80);
    scene.add(fill);

    const bbox = data.bbox;
    if (bbox) {
      const center = new THREE.Vector3(
        (bbox.min[0] + bbox.max[0]) / 2,
        (bbox.min[1] + bbox.max[1]) / 2,
        (bbox.min[2] + bbox.max[2]) / 2,
      );
      const span = Math.max(bbox.max[0] - bbox.min[0], bbox.max[1] - bbox.min[1], bbox.max[2] - bbox.min[2], 20);
      const radius = span * 0.62;
      const distance = radius / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * 1.04;
      camera.position.set(center.x + distance * 0.48, center.y - distance * 0.78, center.z + distance * 0.62);
      camera.lookAt(center);
    }
    renderer.render(scene, camera);
    geometry.dispose();
    material.dispose();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) return null;
    return { light: new Uint8Array(await blob.arrayBuffer()) };
  } catch {
    return null;
  } finally {
    renderer.dispose();
  }
}
