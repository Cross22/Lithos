/**
 * Portrait Phone Touch Controls for Lithos 10x20.
 *
 * Implements:
 *   1. A downward-pointing triangular touch surface (point at bottom center):
 *      - Holding in the center deadzone emits no direction (releases active hold).
 *      - Touching near the top-left corner emits `Key::LEFT` (37).
 *      - Touching near the top-right corner emits `Key::RIGHT` (39).
 *      - Touching near the bottom-center vertex emits `Key::DOWN` (40).
 *   2. A separate tactile button emitting `Key::UP` / rotate (38).
 */
import { useEffect, useRef, useState } from 'react';
import { RotateCw } from 'lucide-react';

export type TouchDirection = 'left' | 'right' | 'down' | null;

const WASM_KEY_BY_DIRECTION: Record<Exclude<TouchDirection, null>, number> = {
  left: 37,
  right: 39,
  down: 40,
};

const WASM_KEY_ROTATE = 38;

// Triangle vertices inside SVG viewBox (0 0 220 144)
const VB_W = 220;
const VB_H = 144;
const VA = { x: 14, y: 10 }; // Top-left -> LEFT
const VB = { x: 206, y: 10 }; // Top-right -> RIGHT
const VC = { x: 110, y: 134 }; // Bottom-center -> DOWN
const CENTROID = {
  x: (VA.x + VB.x + VC.x) / 3,
  y: (VA.y + VB.y + VC.y) / 3,
};

// Minimum barycentric weight required to exit the neutral center deadzone
const CORNER_WEIGHT_THRESHOLD = 0.46;

/**
 * Classifies a point inside the SVG viewBox into a corner direction or
 * neutral center (`null`) using barycentric coordinates relative to the
 * downward-pointing triangle (Top-Left, Top-Right, Bottom-Center).
 */
function classifyTriangleTouch(vx: number, vy: number): TouchDirection {
  const denom = (VB.y - VC.y) * (VA.x - VC.x) + (VC.x - VB.x) * (VA.y - VC.y);
  const wA = ((VB.y - VC.y) * (vx - VC.x) + (VC.x - VB.x) * (vy - VC.y)) / denom;
  const wB = ((VC.y - VA.y) * (vx - VC.x) + (VA.x - VC.x) * (vy - VC.y)) / denom;
  const wC = 1 - wA - wB;

  // Reject touches far outside the triangular surface
  if (wA < -0.18 || wB < -0.18 || wC < -0.18) {
    return null;
  }

  // While finger rests in the center of the triangle, emit nothing
  const maxW = Math.max(wA, wB, wC);
  if (maxW < CORNER_WEIGHT_THRESHOLD) {
    return null;
  }

  if (wA >= wB && wA >= wC) return 'left';
  if (wB >= wA && wB >= wC) return 'right';
  return 'down';
}

interface TouchPadProps {
  heightPx: number;
  rotateLabel: string;
  ariaLabel: string;
  onKeyEvent: (keyCode: number, isDown: boolean) => void;
}

export function TouchPad({ heightPx, rotateLabel, ariaLabel, onKeyEvent }: TouchPadProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const activeDirRef = useRef<TouchDirection>(null);
  const rotatePointerIdRef = useRef<number | null>(null);

  const [activeDir, setActiveDir] = useState<TouchDirection>(null);
  const [rotatePressed, setRotatePressed] = useState(false);

  const setDirection = (nextDir: TouchDirection) => {
    const prevDir = activeDirRef.current;
    if (prevDir === nextDir) return;
    if (prevDir !== null) {
      onKeyEvent(WASM_KEY_BY_DIRECTION[prevDir], false);
    }
    if (nextDir !== null) {
      onKeyEvent(WASM_KEY_BY_DIRECTION[nextDir], true);
    }
    activeDirRef.current = nextDir;
    setActiveDir(nextDir);
  };

  // Ensure any held touch direction is released on unmount or window blur
  useEffect(() => {
    const releaseAll = () => {
      activePointerIdRef.current = null;
      if (activeDirRef.current !== null) {
        onKeyEvent(WASM_KEY_BY_DIRECTION[activeDirRef.current], false);
        activeDirRef.current = null;
        setActiveDir(null);
      }
      if (rotatePointerIdRef.current !== null) {
        rotatePointerIdRef.current = null;
        onKeyEvent(WASM_KEY_ROTATE, false);
        setRotatePressed(false);
      }
    };
    window.addEventListener('blur', releaseAll);
    return () => {
      window.removeEventListener('blur', releaseAll);
      releaseAll();
    };
  }, [onKeyEvent]);

  const updateFromClientCoords = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    // Account for preserveAspectRatio="xMidYMid meet" scaling
    const scale = Math.min(rect.width / VB_W, rect.height / VB_H);
    const renderedW = VB_W * scale;
    const renderedH = VB_H * scale;
    const offsetX = rect.left + (rect.width - renderedW) / 2;
    const offsetY = rect.top + (rect.height - renderedH) / 2;

    const vx = (clientX - offsetX) / scale;
    const vy = (clientY - offsetY) / scale;
    setDirection(classifyTriangleTouch(vx, vy));
  };

  const handleTrianglePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    e.preventDefault();
    if (activePointerIdRef.current !== null) return;
    activePointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore environments without pointer capture support
    }
    updateFromClientCoords(e.clientX, e.clientY);
  };

  const handleTrianglePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    e.preventDefault();
    updateFromClientCoords(e.clientX, e.clientY);
  };

  const handleTrianglePointerEnd = (e: React.PointerEvent<SVGSVGElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    e.preventDefault();
    activePointerIdRef.current = null;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore
    }
    setDirection(null);
  };

  const handleRotateDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
    if (rotatePointerIdRef.current !== null) return;
    rotatePointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    setRotatePressed(true);
    onKeyEvent(WASM_KEY_ROTATE, true);
  };

  const handleRotateEnd = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (rotatePointerIdRef.current !== e.pointerId) return;
    e.preventDefault();
    rotatePointerIdRef.current = null;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore
    }
    setRotatePressed(false);
    onKeyEvent(WASM_KEY_ROTATE, false);
  };

  // Edge midpoints for visual zone highlight polygons inside the triangle
  const midAB = { x: (VA.x + VB.x) / 2, y: (VA.y + VB.y) / 2 };
  const midAC = { x: (VA.x + VC.x) / 2, y: (VA.y + VC.y) / 2 };
  const midBC = { x: (VB.x + VC.x) / 2, y: (VB.y + VC.y) / 2 };

  return (
    <div
      className="w-full flex items-stretch gap-2.5 select-none touch-none"
      style={{ height: `${heightPx}px` }}
    >
      {/* Triangular Directional Touch Surface (Point at Bottom Center) */}
      <div className="flex-1 min-w-0 flex items-center justify-center rounded-md bg-[#16191E] border border-white/[0.08] p-1.5">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${VB_W} ${VB_H}`}
          preserveAspectRatio="xMidYMid meet"
          role="application"
          aria-label={ariaLabel}
          onPointerDown={handleTrianglePointerDown}
          onPointerMove={handleTrianglePointerMove}
          onPointerUp={handleTrianglePointerEnd}
          onPointerCancel={handleTrianglePointerEnd}
          onLostPointerCapture={handleTrianglePointerEnd}
          onContextMenu={(e) => e.preventDefault()}
          className="w-full h-full touch-none cursor-pointer"
        >
          {/* Base Triangle Surface */}
          <polygon
            points={`${VA.x},${VA.y} ${VB.x},${VB.y} ${VC.x},${VC.y}`}
            fill="#1D2128"
            stroke="rgba(255, 255, 255, 0.22)"
            strokeWidth="2.5"
            strokeLinejoin="round"
          />

          {/* Top-Left Corner Zone (Key::LEFT) */}
          <polygon
            points={`${VA.x},${VA.y} ${midAB.x},${midAB.y} ${CENTROID.x},${CENTROID.y} ${midAC.x},${midAC.y}`}
            fill={activeDir === 'left' ? 'rgba(96, 165, 250, 0.28)' : 'transparent'}
            strokeLinejoin="round"
          />

          {/* Top-Right Corner Zone (Key::RIGHT) */}
          <polygon
            points={`${VB.x},${VB.y} ${midBC.x},${midBC.y} ${CENTROID.x},${CENTROID.y} ${midAB.x},${midAB.y}`}
            fill={activeDir === 'right' ? 'rgba(96, 165, 250, 0.28)' : 'transparent'}
            strokeLinejoin="round"
          />

          {/* Bottom-Center Corner Zone (Key::DOWN) */}
          <polygon
            points={`${VC.x},${VC.y} ${midAC.x},${midAC.y} ${CENTROID.x},${CENTROID.y} ${midBC.x},${midBC.y}`}
            fill={activeDir === 'down' ? 'rgba(96, 165, 250, 0.28)' : 'transparent'}
            strokeLinejoin="round"
          />

          {/* Subtle Sector Dividers */}
          <line
            x1={CENTROID.x}
            y1={CENTROID.y}
            x2={midAB.x}
            y2={midAB.y}
            stroke="rgba(255, 255, 255, 0.1)"
            strokeWidth="1.2"
          />
          <line
            x1={CENTROID.x}
            y1={CENTROID.y}
            x2={midAC.x}
            y2={midAC.y}
            stroke="rgba(255, 255, 255, 0.1)"
            strokeWidth="1.2"
          />
          <line
            x1={CENTROID.x}
            y1={CENTROID.y}
            x2={midBC.x}
            y2={midBC.y}
            stroke="rgba(255, 255, 255, 0.1)"
            strokeWidth="1.2"
          />

          {/* Neutral Center Deadzone Ring */}
          <circle
            cx={CENTROID.x}
            cy={CENTROID.y}
            r="17"
            fill="#14171C"
            stroke={activeDir === null ? 'rgba(255, 255, 255, 0.28)' : 'rgba(255, 255, 255, 0.12)'}
            strokeWidth="1.5"
          />
          <circle
            cx={CENTROID.x}
            cy={CENTROID.y}
            r="3.5"
            fill={activeDir === null ? 'rgba(241, 243, 245, 0.65)' : 'rgba(241, 243, 245, 0.25)'}
          />

          {/* Directional Corner Indicators */}
          <text
            x="48"
            y="34"
            textAnchor="middle"
            dominantBaseline="central"
            fill={activeDir === 'left' ? '#FFFFFF' : 'rgba(241, 243, 245, 0.72)'}
            fontSize="16"
            fontFamily="'Press Start 2P', monospace"
          >
            &lt;
          </text>
          <text
            x="172"
            y="34"
            textAnchor="middle"
            dominantBaseline="central"
            fill={activeDir === 'right' ? '#FFFFFF' : 'rgba(241, 243, 245, 0.72)'}
            fontSize="16"
            fontFamily="'Press Start 2P', monospace"
          >
            &gt;
          </text>
          <text
            x="110"
            y="108"
            textAnchor="middle"
            dominantBaseline="central"
            fill={activeDir === 'down' ? '#FFFFFF' : 'rgba(241, 243, 245, 0.72)'}
            fontSize="15"
            fontFamily="'Press Start 2P', monospace"
          >
            v
          </text>
        </svg>
      </div>

      {/* Separate Rotate Button (Key::UP) */}
      <button
        type="button"
        onPointerDown={handleRotateDown}
        onPointerUp={handleRotateEnd}
        onPointerCancel={handleRotateEnd}
        onLostPointerCapture={handleRotateEnd}
        onContextMenu={(e) => e.preventDefault()}
        aria-label={rotateLabel}
        className={`w-[28%] min-w-[82px] max-w-[116px] rounded-md border flex flex-col items-center justify-center gap-2 transition-colors cursor-pointer touch-none shrink-0 ${
          rotatePressed
            ? 'bg-white/20 border-white/40 text-white'
            : 'bg-[#1D2128] border-white/[0.14] text-zinc-200 active:bg-white/15'
        }`}
      >
        <RotateCw className="w-6 h-6" />
        <span className="text-[11px] leading-none">{rotateLabel}</span>
      </button>
    </div>
  );
}
