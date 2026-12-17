// Overlay über dem Video: Gesichts-Box (vier Ecken) und der gesendete Ausschnitt
// (Mund als gedrehtes Quadrat oder unteres Gesicht als Rechteck).
// Wird in jedem requestAnimationFrame aktualisiert und bewegt ausschließlich über
// transform/opacity – kein Layout, kein Repaint der Seite.

import type { Roi } from './mouth';

const CORNER = 18; // px, muss zu .corner in styles.css passen
const EDGE = 2; // Linienstärke der Mundregion in px
const EASE = 0.55; // Anteil, um den sich das Overlay pro Frame dem Ziel nähert

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

function el(parent: HTMLElement, className: string): HTMLElement {
  const node = document.createElement('div');
  node.className = className;
  parent.appendChild(node);
  return node;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export class FaceOverlay {
  private readonly face: HTMLElement;
  private readonly corners: HTMLElement[];
  private readonly roi: HTMLElement;
  private readonly roiFill: HTMLElement;
  private readonly edges: HTMLElement[];

  private scale = 1; // Bildschirm-px je Videopixel
  private target: { box: Box; roi: Roi } | null = null;
  private current: { box: Box; roi: Roi } | null = null;
  private visible = false;

  constructor(private readonly root: HTMLElement) {
    root.replaceChildren();
    this.face = el(root, 'ov-face');
    this.corners = ['tl', 'tr', 'bl', 'br'].map((c) => el(this.face, `corner corner--${c}`));
    this.roi = el(root, 'ov-roi');
    this.roiFill = el(this.roi, 'ov-roi-fill');
    this.edges = ['top', 'bottom', 'left', 'right'].map((e) => el(this.roi, `ov-edge ov-edge--${e}`));
  }

  setScale(scale: number): void {
    this.scale = scale;
  }

  /** Neues Ziel aus der Erkennung (Videopixel). null = kein Gesicht. */
  setTarget(box: Box | null, roi: Roi | null): void {
    if (!box || !roi) {
      this.target = null;
      return;
    }
    this.target = { box, roi };
    if (!this.current) this.current = { box: { ...box }, roi: { ...roi } };
  }

  /** Einmal pro requestAnimationFrame aufrufen. */
  render(): void {
    const show = this.target !== null;
    if (show !== this.visible) {
      this.visible = show;
      this.root.style.opacity = show ? '1' : '0';
    }
    if (!this.target || !this.current) return;

    const c = this.current;
    const t = this.target;
    c.box.x = lerp(c.box.x, t.box.x, EASE);
    c.box.y = lerp(c.box.y, t.box.y, EASE);
    c.box.w = lerp(c.box.w, t.box.w, EASE);
    c.box.h = lerp(c.box.h, t.box.h, EASE);
    c.roi.x = lerp(c.roi.x, t.roi.x, EASE);
    c.roi.y = lerp(c.roi.y, t.roi.y, EASE);
    c.roi.w = lerp(c.roi.w, t.roi.w, EASE);
    c.roi.h = lerp(c.roi.h, t.roi.h, EASE);
    c.roi.angle = lerp(c.roi.angle, t.roi.angle, EASE);

    const s = this.scale;
    const x = c.box.x * s;
    const y = c.box.y * s;
    const w = Math.max(c.box.w * s, CORNER * 2);
    const h = Math.max(c.box.h * s, CORNER * 2);
    this.face.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    const [tl, tr, bl, br] = this.corners;
    tl.style.transform = 'translate3d(0, 0, 0)';
    tr.style.transform = `translate3d(${w - CORNER}px, 0, 0)`;
    bl.style.transform = `translate3d(0, ${h - CORNER}px, 0)`;
    br.style.transform = `translate3d(${w - CORNER}px, ${h - CORNER}px, 0)`;

    const rw = c.roi.w * s;
    const rh = c.roi.h * s;
    this.roi.style.transform = `translate3d(${c.roi.x * s}px, ${c.roi.y * s}px, 0) rotate(${c.roi.angle}rad)`;
    this.roiFill.style.transform = `scale(${rw}, ${rh})`;
    const [top, bottom, left, right] = this.edges;
    top.style.transform = `scaleX(${rw})`;
    bottom.style.transform = `translate3d(0, ${rh - EDGE}px, 0) scaleX(${rw})`;
    left.style.transform = `scaleY(${rh})`;
    right.style.transform = `translate3d(${rw - EDGE}px, 0, 0) scaleY(${rh})`;
  }
}
