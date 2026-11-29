/**
 * Portrait Phone Touch Controls for Lithos 10x20.
 *
 * Layout:
 *   - Left  : Separate marble-textured Rotate button emitting `Key::UP` (38).
 *   - Right : Downward-pointing marble-textured triangular touch surface (point at bottom center):
 *       * Holding in the center deadzone emits nothing.
 *       * Near top-left corner emits `Key::LEFT` (37).
 *       * Near top-right corner emits `Key::RIGHT` (39).
 *       * Near bottom-center corner emits `Key::DOWN` (40).
 *       * Key repeat frequency is proportional to distance from the triangle center:
 *         slightly outside center emits every ~17 frames (~280ms), while touching right
 *         at a corner emits rapidly every ~3 frames (~45ms).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { RotateCw } from 'lucide-react';
import marbleTextureUrl from '../assets/images/grey_marble_border_1795637285425.jpg';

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
const CORNER_WEIGHT_THRESHOLD = 0.45;

// Variable repeat interval bounds (ms): slow near center, fast at corner vertices
const MAX_REPEAT_MS = 280; // ~17 frames at 60fps when just outside center deadzone
const MIN_REPEAT_MS = 45; // ~2.7 frames at 60fps right at the corner

interface TouchSample {
  dir: TouchDirection;
  /** Normalized [0..1] radial distance beyond the center deadzone toward the active corner. */
  intensity: number;
}

/**
 * Classifies a point inside the SVG viewBox into a corner direction and
 * normalized distance-from-center intensity using barycentric coordinates.
 */
function classifyTriangleTouch(vx: number, vy: number): TouchSample {
  const denom = (VB.y - VC.y) * (VA.x - VC.x) + (VC.x - VB.x) * (VA.y - VC.y);
  const wA = ((VB.y - VC.y) * (vx - VC.x) + (VC.x - VB.x) * (vy - VC.y)) / denom;
  const wB = ((VC.y - VA.y) * (vx - VC.x) + (VA.x - VC.x) * (vy - VC.y)) / denom;
  const wC = 1 - wA - wB;

  // Reject touches far outside the triangular surface
  if (wA < -0.18 || wB < -0.18 || wC < -0.18) {
    return { dir: null, intensity: 0 };
  }

  // While finger rests in the center of the triangle, emit nothing
  const maxW = Math.max(wA, wB, wC);
  if (maxW < CORNER_WEIGHT_THRESHOLD) {
    return { dir: null, intensity: 0 };
  }

  const intensity = Math.max(
    0,
    Math.min(1, (maxW - CORNER_WEIGHT_THRESHOLD) / (1 - CORNER_WEIGHT_THRESHOLD))
  );

  if (wA >= wB && wA >= wC) return { dir: 'left', intensity };
  if (wB >= wA && wB >= wC) return { dir: 'right', intensity };
  return { dir: 'down', intensity };
}

interface TouchPadProps {
  heightPx: number;
  rotateLabel: string;
  ariaLabel: string;
  onKeyPulse: (keyCode: number) => void;
}

export function TouchPad({ heightPx, rotateLabel, ariaLabel, onKeyPulse }: TouchPadProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const activeDirRef = useRef<TouchDirection>(null);
  const intensityRef = useRef<number>(0);
  const lastPulseTimeRef = useRef<number>(0);
  const rafIdRef = useRef<number | null>(null);
  const rotatePointerIdRef = useRef<number | null>(null);

  const [activeDir, setActiveDir] = useState<TouchDirection>(null);
  const [activeIntensity, setActiveIntensity] = useState(0);
  const [rotatePressed, setRotatePressed] = useState(false);

  const stopRepeatLoop = useCallback(() => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
  }, []);

  const startRepeatLoop = useCallback(() => {
    if (rafIdRef.current !== null) return;
    const step = (now: number) => {
      const dir = activeDirRef.current;
      if (dir === null) {
        rafIdRef.current = null;
        return;
      }
      const intervalMs = MAX_REPEAT_MS - intensityRef.current * (MAX_REPEAT_MS - MIN_REPEAT_MS);
      if (now - lastPulseTimeRef.current >= intervalMs) {
        lastPulseTimeRef.current = now;
        onKeyPulse(WASM_KEY_BY_DIRECTION[dir]);
      }
      rafIdRef.current = requestAnimationFrame(step);
    };
    rafIdRef.current = requestAnimationFrame(step);
  }, [onKeyPulse]);

  const applySample = useCallback(
    (sample: TouchSample) => {
      const prevDir = activeDirRef.current;
      intensityRef.current = sample.intensity;
      setActiveIntensity(sample.intensity);

      if (sample.dir === null) {
        if (prevDir !== null) {
          activeDirRef.current = null;
          setActiveDir(null);
          stopRepeatLoop();
        }
        return;
      }

      if (prevDir !== sample.dir) {
        activeDirRef.current = sample.dir;
        setActiveDir(sample.dir);
        lastPulseTimeRef.current = performance.now();
        onKeyPulse(WASM_KEY_BY_DIRECTION[sample.dir]);
        startRepeatLoop();
      }
    },
    [onKeyPulse, startRepeatLoop, stopRepeatLoop]
  );

  // Stop repeating on unmount or window blur
  useEffect(() => {
    const releaseAll = () => {
      activePointerIdRef.current = null;
      activeDirRef.current = null;
      intensityRef.current = 0;
      rotatePointerIdRef.current = null;
      stopRepeatLoop();
      setActiveDir(null);
      setActiveIntensity(0);
      setRotatePressed(false);
    };
    window.addEventListener('blur', releaseAll);
    return () => {
      window.removeEventListener('blur', releaseAll);
      releaseAll();
    };
  }, [stopRepeatLoop]);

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
    applySample(classifyTriangleTouch(vx, vy));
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
    applySample({ dir: null, intensity: 0 });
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
    onKeyPulse(WASM_KEY_ROTATE);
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
  };

  // Edge midpoints for visual sector dividers & corner highlights inside the marble triangle
  const midAB = { x: (VA.x + VB.x) / 2, y: (VA.y + VB.y) / 2 };
  const midAC = { x: (VA.x + VC.x) / 2, y: (VA.y + VC.y) / 2 };
  const midBC = { x: (VB.x + VC.x) / 2, y: (VB.y + VC.y) / 2 };
  const activeFillAlpha = (0.2 + activeIntensity * 0.34).toFixed(2);

  return (
    <div
      className="w-full flex items-stretch gap-2.5 select-none touch-none"
      style={{ height: `${heightPx}px` }}
    >
      {/* Left: Separate Carved Marble Rotate Button (Key::UP) */}
      <button
        type="button"
        onPointerDown={handleRotateDown}
        onPointerUp={handleRotateEnd}
        onPointerCancel={handleRotateEnd}
        onLostPointerCapture={handleRotateEnd}
        onContextMenu={(e) => e.preventDefault()}
        aria-label={rotateLabel}
        className={`w-[28%] min-w-[82px] max-w-[116px] rounded-md border border-white/20 flex flex-col items-center justify-center gap-2 transition-transform cursor-pointer touch-none shrink-0 text-white ${
          rotatePressed ? 'marble-control-pressed scale-[0.98]' : 'marble-control'
        }`}
      >
        <RotateCw className="w-6 h-6 drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]" />
        <span className="text-[11px] leading-none drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]">
          {rotateLabel}
        </span>
      </button>

      {/* Right: Carved Marble Triangular Directional Touch Surface (Point at Bottom Center) */}
      <div className="flex-1 min-w-0 flex items-center justify-center rounded-md marble-well-recess bg-[#0B0D10] border border-white/[0.1] p-1.5">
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
          <defs>
            <pattern
              id="lithos-marble-pad"
              patternUnits="userSpaceOnUse"
              width={VB_W}
              height={VB_H}
            >
              <image
                href={marbleTextureUrl}
                x="0"
                y="0"
                width={VB_W}
                height={VB_H}
                preserveAspectRatio="xMidYMid slice"
              />
            </pattern>
            <linearGradient id="lithos-marble-shade" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="rgba(18, 22, 27, 0.25)" />
              <stop offset="55%" stopColor="rgba(12, 15, 19, 0.44)" />
              <stop offset="100%" stopColor="rgba(8, 10, 14, 0.62)" />
            </linearGradient>
          </defs>

          {/* Marble Textured Base Triangle */}
          <polygon
            points={`${VA.x},${VA.y} ${VB.x},${VB.y} ${VC.x},${VC.y}`}
            fill="url(#lithos-marble-pad)"
          />
          <polygon
            points={`${VA.x},${VA.y} ${VB.x},${VB.y} ${VC.x},${VC.y}`}
            fill="url(#lithos-marble-shade)"
            stroke="rgba(255, 255, 255, 0.34)"
            strokeWidth="2.5"
            strokeLinejoin="round"
          />

          {/* Top-Left Corner Zone (Key::LEFT) */}
          <polygon
            points={`${VA.x},${VA.y} ${midAB.x},${midAB.y} ${CENTROID.x},${CENTROID.y} ${midAC.x},${midAC.y}`}
            fill={activeDir === 'left' ? `rgba(255, 255, 255, ${activeFillAlpha})` : 'transparent'}
            strokeLinejoin="round"
          />

          {/* Top-Right Corner Zone (Key::RIGHT) */}
          <polygon
            points={`${VB.x},${VB.y} ${midBC.x},${midBC.y} ${CENTROID.x},${CENTROID.y} ${midAB.x},${midAB.y}`}
            fill={activeDir === 'right' ? `rgba(255, 255, 255, ${activeFillAlpha})` : 'transparent'}
            strokeLinejoin="round"
          />

          {/* Bottom-Center Corner Zone (Key::DOWN) */}
          <polygon
            points={`${VC.x},${VC.y} ${midAC.x},${midAC.y} ${CENTROID.x},${CENTROID.y} ${midBC.x},${midBC.y}`}
            fill={activeDir === 'down' ? `rgba(255, 255, 255, ${activeFillAlpha})` : 'transparent'}
            strokeLinejoin="round"
          />

          {/* Subtle Carved Sector Dividers */}
          <line
            x1={CENTROID.x}
            y1={CENTROID.y}
            x2={midAB.x}
            y2={midAB.y}
            stroke="rgba(255, 255, 255, 0.16)"
            strokeWidth="1.2"
          />
          <line
            x1={CENTROID.x}
            y1={CENTROID.y}
            x2={midAC.x}
            y2={midAC.y}
            stroke="rgba(255, 255, 255, 0.16)"
            strokeWidth="1.2"
          />
          <line
            x1={CENTROID.x}
            y1={CENTROID.y}
            x2={midBC.x}
            y2={midBC.y}
            stroke="rgba(255, 255, 255, 0.16)"
            strokeWidth="1.2"
          />

          {/* Neutral Center Deadzone Ring */}
          <circle
            cx={CENTROID.x}
            cy={CENTROID.y}
            r="17"
            fill="rgba(11, 13, 16, 0.68)"
            stroke={activeDir === null ? 'rgba(255, 255, 255, 0.45)' : 'rgba(255, 255, 255, 0.2)'}
            strokeWidth="1.5"
          />
          <circle
            cx={CENTROID.x}
            cy={CENTROID.y}
            r="3.5"
            fill={activeDir === null ? 'rgba(255, 255, 255, 0.85)' : 'rgba(255, 255, 255, 0.35)'}
          />

          {/* High-Contrast Directional Corner Indicators */}
          <text
            x="48"
            y="34"
            textAnchor="middle"
            dominantBaseline="central"
            fill={activeDir === 'left' ? '#FFFFFF' : 'rgba(255, 255, 255, 0.88)'}
            stroke="rgba(0, 0, 0, 0.75)"
            strokeWidth="3"
            paintOrder="stroke"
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
            fill={activeDir === 'right' ? '#FFFFFF' : 'rgba(255, 255, 255, 0.88)'}
            stroke="rgba(0, 0, 0, 0.75)"
            strokeWidth="3"
            paintOrder="stroke"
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
            fill={activeDir === 'down' ? '#FFFFFF' : 'rgba(255, 255, 255, 0.88)'}
            stroke="rgba(0, 0, 0, 0.75)"
            strokeWidth="3"
            paintOrder="stroke"
            fontSize="15"
            fontFamily="'Press Start 2P', monospace"
          >
            v
          </text>
        </svg>
      </div>
    </div>
  );
}
