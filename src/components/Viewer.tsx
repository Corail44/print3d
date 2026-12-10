import { useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { A1_MINI } from "../lib/api";

type Props = { stl: ArrayBuffer | null; fits: boolean };

/** Aperçu 3D : plateau A1 mini 180 x 180, volume d'impression, pièce posée au centre. */
export default function Viewer({ stl, fits }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const ctx = useRef<{
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    renderer: THREE.WebGLRenderer;
    mesh: THREE.Mesh | null;
    volume: THREE.LineSegments;
  } | null>(null);

  // initialisation
  useEffect(() => {
    const host = hostRef.current!;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x15171c);

    const camera = new THREE.PerspectiveCamera(40, 1, 1, 5000);
    camera.up.set(0, 0, 1);
    camera.position.set(260, -300, 240);

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    host.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0, 30);
    controls.enableDamping = true;

    scene.add(new THREE.HemisphereLight(0xffffff, 0x334055, 1.4));
    const sun = new THREE.DirectionalLight(0xffffff, 1.8);
    sun.position.set(200, -150, 400);
    scene.add(sun);

    // plateau
    const bed = new THREE.Mesh(
      new THREE.PlaneGeometry(A1_MINI, A1_MINI),
      new THREE.MeshStandardMaterial({ color: 0x2a2e36, roughness: 0.9 }),
    );
    bed.position.z = -0.05;
    scene.add(bed);
    const grid = new THREE.GridHelper(A1_MINI, 18, 0x4a505c, 0x343842);
    grid.rotation.x = Math.PI / 2;
    scene.add(grid);

    // volume d'impression
    const volume = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(A1_MINI, A1_MINI, A1_MINI)),
      new THREE.LineBasicMaterial({ color: 0x3d7bd9, transparent: true, opacity: 0.35 }),
    );
    volume.position.z = A1_MINI / 2;
    scene.add(volume);

    ctx.current = { scene, camera, controls, renderer, mesh: null, volume };

    const resize = () => {
      const w = host.clientWidth;
      const h = host.clientHeight;
      renderer.setSize(w, h);
      camera.aspect = w / Math.max(h, 1);
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(host);
    resize();

    let raf = 0;
    const loop = () => {
      controls.update();
      renderer.render(scene, camera);
      raf = requestAnimationFrame(loop);
    };
    loop();

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      controls.dispose();
      renderer.dispose();
      host.removeChild(renderer.domElement);
      ctx.current = null;
    };
  }, []);

  // modèle
  useEffect(() => {
    const c = ctx.current;
    if (!c) return;
    if (c.mesh) {
      c.scene.remove(c.mesh);
      c.mesh.geometry.dispose();
      (c.mesh.material as THREE.Material).dispose();
      c.mesh = null;
    }
    if (!stl) return;

    const geom = new STLLoader().parse(stl);
    geom.computeBoundingBox();
    const bb = geom.boundingBox!;
    // centré sur le plateau, posé sur z = 0
    geom.translate(-(bb.min.x + bb.max.x) / 2, -(bb.min.y + bb.max.y) / 2, -bb.min.z);
    geom.computeVertexNormals();

    const mesh = new THREE.Mesh(
      geom,
      new THREE.MeshStandardMaterial({ color: 0xe8772e, roughness: 0.55, metalness: 0.05 }),
    );
    c.scene.add(mesh);
    c.mesh = mesh;

    // cadrage
    const size = new THREE.Vector3();
    bb.getSize(size);
    const r = Math.max(size.x, size.y, size.z, 40);
    c.controls.target.set(0, 0, size.z / 2);
    c.camera.position.set(r * 1.3, -r * 1.6, r * 1.2 + size.z / 2);
  }, [stl]);

  // couleur du volume selon que la pièce tient ou non
  useEffect(() => {
    const m = ctx.current?.volume.material as THREE.LineBasicMaterial | undefined;
    if (m) {
      m.color.set(fits ? 0x3d7bd9 : 0xe0443a);
      m.opacity = fits ? 0.35 : 0.9;
    }
  }, [fits]);

  return <div className="viewer" ref={hostRef} />;
}
