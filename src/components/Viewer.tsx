import { useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { STLLoader } from "three/examples/jsm/loaders/STLLoader.js";
import { CSS2DObject, CSS2DRenderer } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import { A1_MINI } from "../lib/api";

export type ViewName = "3d" | "dessus" | "face" | "cote" | "plateau";
type Props = {
  stl: ArrayBuffer | null;
  fits: boolean;
  showDims: boolean;
  view: { name: ViewName; n: number };
};

const cm = (mm: number) => `${(mm / 10).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} cm`;

/** Aperçu 3D : plateau A1 mini, volume d'impression, cotes de la pièce, vues prédéfinies. */
export default function Viewer({ stl, fits, showDims, view }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const ctx = useRef<{
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    renderer: THREE.WebGLRenderer;
    labels: CSS2DRenderer;
    mesh: THREE.Mesh | null;
    dims: THREE.Group | null;
    volume: THREE.LineSegments;
    size: THREE.Vector3;
  } | null>(null);

  // ------------------------------------------------------------ initialisation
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

    const labels = new CSS2DRenderer();
    labels.domElement.className = "labels-layer";
    host.appendChild(labels.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0, 30);
    controls.enableDamping = true;

    scene.add(new THREE.HemisphereLight(0xffffff, 0x334055, 1.4));
    const sun = new THREE.DirectionalLight(0xffffff, 1.8);
    sun.position.set(200, -150, 400);
    scene.add(sun);

    const bed = new THREE.Mesh(
      new THREE.PlaneGeometry(A1_MINI, A1_MINI),
      new THREE.MeshStandardMaterial({ color: 0x2a2e36, roughness: 0.9 }),
    );
    bed.position.z = -0.05;
    scene.add(bed);
    const grid = new THREE.GridHelper(A1_MINI, 18, 0x4a505c, 0x343842);
    grid.rotation.x = Math.PI / 2;
    scene.add(grid);

    // repère « avant » du plateau
    const front = document.createElement("div");
    front.className = "bed-label";
    front.textContent = "avant de l'imprimante";
    const frontObj = new CSS2DObject(front);
    frontObj.position.set(0, -A1_MINI / 2 - 8, 0);
    scene.add(frontObj);

    const volume = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(A1_MINI, A1_MINI, A1_MINI)),
      new THREE.LineBasicMaterial({ color: 0x3d7bd9, transparent: true, opacity: 0.35 }),
    );
    volume.position.z = A1_MINI / 2;
    scene.add(volume);

    ctx.current = {
      scene,
      camera,
      controls,
      renderer,
      labels,
      mesh: null,
      dims: null,
      volume,
      size: new THREE.Vector3(60, 60, 60),
    };

    const resize = () => {
      const w = host.clientWidth;
      const h = host.clientHeight;
      renderer.setSize(w, h);
      labels.setSize(w, h);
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
      labels.render(scene, camera);
      raf = requestAnimationFrame(loop);
    };
    loop();

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      controls.dispose();
      renderer.dispose();
      host.removeChild(renderer.domElement);
      host.removeChild(labels.domElement);
      ctx.current = null;
    };
  }, []);

  // ------------------------------------------------------------ vues
  function setView(name: ViewName) {
    const c = ctx.current;
    if (!c) return;
    const s = name === "plateau" ? new THREE.Vector3(A1_MINI, A1_MINI, 40) : c.size;
    const r = Math.max(s.x, s.y, s.z, 40);
    const zc = name === "plateau" ? 0 : s.z / 2;
    c.controls.target.set(0, 0, zc);
    const pos: Record<ViewName, [number, number, number]> = {
      "3d": [r * 1.3, -r * 1.6, r * 1.2 + zc],
      dessus: [0, -r * 0.02, r * 2.6],
      face: [0, -r * 2.6, zc],
      cote: [r * 2.6, 0, zc],
      plateau: [r * 0.9, -r * 1.2, r * 1.1],
    };
    c.camera.position.set(...pos[name]);
  }

  useEffect(() => {
    if (view.n > 0) setView(view.name);
  }, [view]); // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------ cotes
  function buildDims(size: THREE.Vector3) {
    const g = new THREE.Group();
    const mat = new THREE.LineBasicMaterial({ color: 0xffd166 });
    const off = Math.max(6, Math.max(size.x, size.y, size.z) * 0.07);
    const tick = off * 0.35;
    const seg = (pts: number[][]) => {
      const geo = new THREE.BufferGeometry().setFromPoints(pts.map((p) => new THREE.Vector3(...p)));
      g.add(new THREE.LineSegments(geo, mat));
    };
    const label = (text: string, p: number[], cls = "") => {
      const d = document.createElement("div");
      d.className = "dim-label " + cls;
      d.textContent = text;
      const o = new CSS2DObject(d);
      o.position.set(p[0], p[1], p[2]);
      g.add(o);
    };
    const hx = size.x / 2;
    const hy = size.y / 2;
    // largeur (X), devant la pièce
    const yF = -hy - off;
    seg([[-hx, yF, 0], [hx, yF, 0], [-hx, yF - tick, 0], [-hx, yF + tick, 0], [hx, yF - tick, 0], [hx, yF + tick, 0]]);
    label(`largeur ${cm(size.x)}`, [0, yF, 0]);
    // profondeur (Y), à droite
    const xR = hx + off;
    seg([[xR, -hy, 0], [xR, hy, 0], [xR - tick, -hy, 0], [xR + tick, -hy, 0], [xR - tick, hy, 0], [xR + tick, hy, 0]]);
    label(`profondeur ${cm(size.y)}`, [xR, 0, 0]);
    // hauteur (Z), coin avant droit
    seg([[xR, yF, 0], [xR, yF, size.z], [xR - tick, yF, size.z], [xR + tick, yF, size.z]]);
    label(`hauteur ${cm(size.z)}`, [xR, yF, size.z / 2]);
    return g;
  }

  // ------------------------------------------------------------ modèle
  useEffect(() => {
    const c = ctx.current;
    if (!c) return;
    if (c.mesh) {
      c.scene.remove(c.mesh);
      c.mesh.geometry.dispose();
      (c.mesh.material as THREE.Material).dispose();
      c.mesh = null;
    }
    if (c.dims) {
      c.dims.traverse((o) => o instanceof CSS2DObject && o.element.remove());
      c.scene.remove(c.dims);
      c.dims = null;
    }
    if (!stl) return;

    const geom = new STLLoader().parse(stl);
    geom.computeBoundingBox();
    const bb = geom.boundingBox!;
    geom.translate(-(bb.min.x + bb.max.x) / 2, -(bb.min.y + bb.max.y) / 2, -bb.min.z);
    geom.computeVertexNormals();
    const mesh = new THREE.Mesh(
      geom,
      new THREE.MeshStandardMaterial({ color: 0xe8772e, roughness: 0.55, metalness: 0.05 }),
    );
    c.scene.add(mesh);
    c.mesh = mesh;

    bb.getSize(c.size);
    c.dims = buildDims(c.size);
    c.dims.visible = showDims;
    c.scene.add(c.dims);
    setView("3d");
  }, [stl]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const c = ctx.current;
    if (c?.dims) {
      c.dims.visible = showDims;
      c.dims.traverse((o) => {
        if (o instanceof CSS2DObject) o.element.style.display = showDims ? "" : "none";
      });
    }
  }, [showDims]);

  useEffect(() => {
    const m = ctx.current?.volume.material as THREE.LineBasicMaterial | undefined;
    if (m) {
      m.color.set(fits ? 0x3d7bd9 : 0xe0443a);
      m.opacity = fits ? 0.35 : 0.9;
    }
  }, [fits]);

  return <div className="viewer" ref={hostRef} />;
}
