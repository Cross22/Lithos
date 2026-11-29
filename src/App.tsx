/**
 * Root Lithos 10x20 Game Application.
 *
 * Responsibilities:
 *   1. Loads and drives the C++ WebAssembly game engine (`CppWasmEngine`) at 60fps.
 *   2. Uses a ResizeObserver to dynamically compute the largest square `tileSize`
 *      that keeps all 20 rows + the grey marble border visible inside the viewport.
 *   3. Routes keyboard events (Arrow keys, WASD, Space, P/Esc, R, Enter) directly
 *      to the C++ WASM layer via `onKeyEvent`.
 *   4. Renders the right-side readout panel (Score, Best, Elapsed Time, Lines,
 *      Level, Next Tile preview, and control legend) and game state overlays.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Volume2, VolumeX, RotateCcw, Pause, Play } from 'lucide-react';
import {
  CppWasmEngine,
  GameSnapshot,
  GameState,
  GameStateValue,
  WasmEvent,
} from './wasm/engine';
import { GameCanvas, NextPieceCanvas } from './components/GameCanvas';
import { TouchPad } from './components/TouchPad';
import { soundEngine } from './audio/sound';
import { detectBrowserLanguage, getTranslations, Language } from './i18n';

const BOARD_COLS = 10;
const BOARD_ROWS = 20;

/**
 * Physical key mapping from `KeyboardEvent.code` to the integer key codes
 * handled inside `src/cpp/game.cpp`. Using `e.code` ensures WASD works
 * consistently regardless of Caps Lock or keyboard layout modifiers.
 */
const CODE_TO_WASM_KEY: Record<string, number> = {
  Enter: 13,
  Escape: 27,
  Space: 32,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  KeyA: 65,
  KeyD: 68,
  KeyP: 80,
  KeyR: 82,
  KeyS: 83,
  KeyW: 87,
};

/** Formats C++ elapsed milliseconds as `MM:SS.d` with fixed-width padding. */
function formatElapsedTime(ms: number): string {
  const safeMs = Math.max(0, Math.floor(ms));
  const totalSeconds = Math.floor(safeMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const tenths = Math.floor((safeMs % 1000) / 100);
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return `${mm}:${ss}.${tenths}`;
}

export default function App() {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const shakeTargetRef = useRef<HTMLDivElement | null>(null);
  const shakeStateRef = useRef<{
    startMs: number;
    durationMs: number;
    amplitudePx: number;
  } | null>(null);
  const engineRef = useRef<CppWasmEngine | null>(null);

  const [loadError, setLoadError] = useState<string | null>(null);
  const [wasmReady, setWasmReady] = useState(false);
  const [frameVersion, setFrameVersion] = useState(0);
  const [muted, setMuted] = useState(false);
  const [language, setLanguage] = useState<Language>(() => detectBrowserLanguage());

  const t = getTranslations(language);

  // HUD state mirrored from C++ WASM getters
  const [gameState, setGameState] = useState<GameStateValue>(GameState.TITLE);
  const [score, setScore] = useState(0);
  const [highScore, setHighScore] = useState(0);
  const [lines, setLines] = useState(0);
  const [level, setLevel] = useState(1);
  const [elapsedMs, setElapsedMs] = useState(0);

  // Latest zero-copy memory views passed down to the Canvas renderers
  const snapshotRef = useRef<GameSnapshot | null>(null);

  // Computed pixel geometry ensuring all 20 rows fit inside the viewport
  const [layout, setLayout] = useState({
    tileSize: 32,
    borderPx: 22,
    hudWidth: 300,
    gapPx: 32,
    previewSize: 176,
    compact: false,
    portraitPhone: false,
    touchPadHeight: 164,
    portraitWidth: 340,
  });

  /** Updates GPU transform on `shakeTargetRef` synchronously with the 60fps loop. */
  const applyShakeTransform = useCallback((now = performance.now()) => {
    const el = shakeTargetRef.current;
    const shake = shakeStateRef.current;
    if (!el) return;
    if (!shake) {
      if (el.style.transform !== '') {
        el.style.transform = '';
      }
      return;
    }

    const elapsed = now - shake.startMs;
    if (elapsed >= shake.durationMs) {
      shakeStateRef.current = null;
      el.style.transform = '';
      return;
    }

    const progress = Math.max(0, elapsed / shake.durationMs);
    const decay = Math.pow(1 - progress, 1.3);
    const angle = progress * Math.PI * 7;
    const dx = Math.cos(angle) * shake.amplitudePx * decay;
    const dy = Math.sin(angle * 0.85) * shake.amplitudePx * 0.55 * decay;
    el.style.transform = `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0)`;
  }, []);

  /** Triggers a brief architectural impact shake alongside the line-clear sound. */
  const triggerScreenShake = useCallback(
    (isQuad: boolean) => {
      if (
        typeof window !== 'undefined' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ) {
        return;
      }

      const now = performance.now();
      shakeStateRef.current = {
        startMs: now,
        durationMs: isQuad ? 420 : 320,
        amplitudePx: isQuad ? 12 : 8,
      };
      applyShakeTransform(now);
    },
    [applyShakeTransform]
  );

  /** Pulls fresh state from C++ WASM, updates React HUD, and fires audio cues/shake. */
  const syncFromSnapshot = useCallback(
    (snap: GameSnapshot) => {
      snapshotRef.current = snap;
      setGameState(snap.state);
      setScore(snap.score);
      setHighScore(snap.highScore);
      setLines(snap.lines);
      setLevel(snap.level);
      setElapsedMs(snap.elapsedMs);
      setFrameVersion((v) => (v + 1) & 0x3fffffff);
      soundEngine.syncGameState(snap.state);
      if (snap.events !== 0) {
        soundEngine.playEvents(snap.events);
        if ((snap.events & (WasmEvent.CLEAR | WasmEvent.QUAD)) !== 0) {
          triggerScreenShake((snap.events & WasmEvent.QUAD) !== 0);
        }
      }
    },
    [triggerScreenShake]
  );

  // Keep HTML lang attribute and UI language synced with browser language settings
  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  useEffect(() => {
    const handleLanguageChange = () => {
      setLanguage(detectBrowserLanguage());
    };
    window.addEventListener('languagechange', handleLanguageChange);
    return () => window.removeEventListener('languagechange', handleLanguageChange);
  }, []);

  // Load and initialize the C++ WebAssembly binary on mount
  useEffect(() => {
    let cancelled = false;
    CppWasmEngine.load('/game.wasm')
      .then((engine) => {
        if (cancelled) return;
        engineRef.current = engine;
        syncFromSnapshot(engine.getSnapshot());
        setWasmReady(true);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(
          err instanceof Error
            ? err.message
            : getTranslations(detectBrowserLanguage()).engineErrorFallback
        );
      });

    return () => {
      cancelled = true;
    };
  }, [syncFromSnapshot]);

  // Dynamically scale square tiles and marble border so all 20 rows remain visible
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;

    const computeLayout = () => {
      const rect = el.getBoundingClientRect();
      const availW = Math.max(280, rect.width);
      const availH = Math.max(240, rect.height);

      const portraitPhone = availH > availW && availW < 640;

      if (portraitPhone) {
        const topBarH = Math.max(50, Math.min(62, Math.round(availH * 0.076)));
        const scoreBarH = 36;
        const touchPadHeight = Math.max(132, Math.min(188, Math.round(availH * 0.22)));
        const gapPx = availH >= 740 ? 10 : 6;
        const outerPad = availH >= 740 ? 16 : 10;

        const boardAreaH = Math.max(
          180,
          availH - topBarH - scoreBarH - touchPadHeight - gapPx * 3 - outerPad
        );
        const boardAreaW = Math.max(160, availW - 16);

        let tileSize = Math.floor(Math.min(boardAreaW / 11.04, boardAreaH / 21.04));
        tileSize = Math.max(10, Math.min(44, tileSize));

        let borderPx = Math.max(8, Math.round(tileSize * 0.52));
        while (
          tileSize > 10 &&
          (BOARD_ROWS * tileSize + borderPx * 2 > boardAreaH ||
            BOARD_COLS * tileSize + borderPx * 2 > boardAreaW)
        ) {
          tileSize -= 1;
          borderPx = Math.max(8, Math.round(tileSize * 0.52));
        }

        const boardOuterW = BOARD_COLS * tileSize + borderPx * 2;
        const portraitWidth = Math.min(availW - 12, Math.max(boardOuterW, 320), 440);

        setLayout({
          tileSize,
          borderPx,
          hudWidth: portraitWidth,
          gapPx,
          previewSize: topBarH - 12,
          compact: true,
          portraitPhone: true,
          touchPadHeight,
          portraitWidth,
        });
        return;
      }

      const compact = availW < 640;
      const hudWidth =
        availW >= 960 ? 300 : availW >= 640 ? 258 : Math.max(164, Math.floor(availW * 0.41));
      const hudPad = compact ? 12 : 20;
      const innerHudW = hudWidth - hudPad * 2;
      const previewSize = Math.max(
        84,
        Math.min(
          innerHudW - 16,
          Math.floor(availH * (compact ? 0.16 : 0.24)),
          compact ? 104 : 188
        )
      );
      const gapPx = availW >= 960 ? 36 : availW >= 640 ? 24 : 14;
      const padMargin = availW >= 640 ? 16 : 8;

      const boardAreaW = Math.max(140, availW - hudWidth - gapPx - padMargin);
      const boardAreaH = Math.max(220, availH - padMargin);

      // Marble frame thickness = 0.72 * tileSize on each side:
      //   Total width  = 10 * tileSize + 2 * (0.72 * tileSize) = 11.44 * tileSize
      //   Total height = 20 * tileSize + 2 * (0.72 * tileSize) = 21.44 * tileSize
      let tileSize = Math.floor(Math.min(boardAreaW / 11.44, boardAreaH / 21.44));
      tileSize = Math.max(10, Math.min(44, tileSize));

      // Guard against integer rounding pushing the board 1px outside available bounds
      let borderPx = Math.max(10, Math.round(tileSize * 0.72));
      while (
        tileSize > 10 &&
        (BOARD_ROWS * tileSize + borderPx * 2 > boardAreaH ||
          BOARD_COLS * tileSize + borderPx * 2 > boardAreaW)
      ) {
        tileSize -= 1;
        borderPx = Math.max(10, Math.round(tileSize * 0.72));
      }

      setLayout({
        tileSize,
        borderPx,
        hudWidth,
        gapPx,
        previewSize,
        compact,
        portraitPhone: false,
        touchPadHeight: 164,
        portraitWidth: 340,
      });
    };

    computeLayout();
    const observer = new ResizeObserver(computeLayout);
    observer.observe(el);
    window.addEventListener('resize', computeLayout);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', computeLayout);
    };
  }, []);

  // Main 60fps requestAnimationFrame loop driving C++ tick(dt_ms)
  useEffect(() => {
    if (!wasmReady) return;
    let rafId = 0;
    let lastTime = performance.now();

    const frame = (now: number) => {
      const dt = now - lastTime;
      lastTime = now;

      const engine = engineRef.current;
      if (engine) {
        engine.tick(dt);
        syncFromSnapshot(engine.getSnapshot());
      }
      applyShakeTransform();
      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
  }, [wasmReady, syncFromSnapshot, applyShakeTransform]);

  // Global keyboard handler routing Arrow keys, WASD, and shortcuts straight to C++
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const wasmKey = CODE_TO_WASM_KEY[e.code];
      if (wasmKey === undefined) return;

      // Prevent browser scrolling or button activation on gameplay keys
      if (
        e.code === 'ArrowUp' ||
        e.code === 'ArrowDown' ||
        e.code === 'ArrowLeft' ||
        e.code === 'ArrowRight' ||
        e.code === 'Space'
      ) {
        e.preventDefault();
      }

      // Ignore OS key repeat events; C++ handles smooth DAS/ARR auto-repeat internally
      if (e.repeat) return;

      soundEngine.unlock();
      const engine = engineRef.current;
      if (!engine) return;

      engine.onKeyEvent(wasmKey, true);
      syncFromSnapshot(engine.getSnapshot());
      if (e.code === 'KeyR') {
        soundEngine.restartMusic();
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      const wasmKey = CODE_TO_WASM_KEY[e.code];
      if (wasmKey === undefined) return;

      const engine = engineRef.current;
      if (!engine) return;

      engine.onKeyEvent(wasmKey, false);
      syncFromSnapshot(engine.getSnapshot());
    };

    // Release held directional inputs if window loses focus so pieces do not stick
    const handleBlur = () => {
      const engine = engineRef.current;
      if (!engine) return;
      [37, 38, 39, 40, 65, 68, 83, 87].forEach((code) => engine.onKeyEvent(code, false));
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, [syncFromSnapshot]);

  /** Starts or restarts the game in C++ and blurs the button so Space hard-drops. */
  const handleStart = (e?: React.MouseEvent<HTMLButtonElement>) => {
    e?.currentTarget.blur();
    soundEngine.unlock();
    const engine = engineRef.current;
    if (!engine) return;
    engine.startGame();
    syncFromSnapshot(engine.getSnapshot());
    soundEngine.restartMusic();
  };

  /** Pauses or resumes C++ gravity and elapsed timer. */
  const handleTogglePause = (e?: React.MouseEvent<HTMLButtonElement>) => {
    e?.currentTarget.blur();
    soundEngine.unlock();
    const engine = engineRef.current;
    if (!engine) return;
    engine.togglePause();
    syncFromSnapshot(engine.getSnapshot());
  };

  /** Toggles Web Audio API sound synthesis without affecting C++ engine state. */
  const handleToggleMute = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.currentTarget.blur();
    soundEngine.unlock();
    const nextMuted = !muted;
    soundEngine.setMuted(nextMuted);
    setMuted(nextMuted);
  };

  /** Dispatches an atomic press+release key pulse from the touch pad or rotate button. */
  const handleTouchKeyPulse = useCallback(
    (keyCode: number) => {
      soundEngine.unlock();
      const engine = engineRef.current;
      if (!engine) return;
      engine.onKeyEvent(keyCode, true);
      engine.onKeyEvent(keyCode, false);
      syncFromSnapshot(engine.getSnapshot());
    },
    [syncFromSnapshot]
  );

  const boardInnerW = layout.tileSize * BOARD_COLS;
  const boardInnerH = layout.tileSize * BOARD_ROWS;

  const boardElement = (
    <div className="flex items-center justify-center shrink-0">
      <div
        className="marble-frame rounded-[6px] relative"
        style={{ padding: `${layout.borderPx}px` }}
        aria-label={t.boardAriaLabel}
      >
        <div
          className="marble-well-recess relative bg-[#0B0D10] overflow-hidden"
          style={{
            width: `${boardInnerW}px`,
            height: `${boardInnerH}px`,
          }}
        >
          <GameCanvas
            tileSize={layout.tileSize}
            cols={BOARD_COLS}
            rows={BOARD_ROWS}
            renderGrid={snapshotRef.current?.renderGrid ?? null}
            frameVersion={frameVersion}
          />

          {/* Loading WebAssembly Engine State */}
          {!wasmReady && !loadError && (
            <div className="absolute inset-0 bg-[#0B0D10]/86 flex flex-col items-center justify-center px-4 text-center">
              <p className="text-xs sm:text-[13px] text-zinc-300 leading-relaxed">
                {t.loadingEngine}
              </p>
            </div>
          )}

          {/* Title Menu Overlay */}
          {wasmReady && gameState === GameState.TITLE && (
            <div className="absolute inset-0 bg-[#0B0D10]/86 backdrop-blur-[2px] flex flex-col items-center justify-center px-4 text-center">
              <h1 className="font-display text-xl sm:text-2xl tracking-tight text-white mb-4">
                Lithos
              </h1>
              <p className="text-xs sm:text-[13px] text-zinc-300 max-w-[260px] leading-relaxed mb-6">
                {t.titleTagline}
              </p>
              <button
                type="button"
                onClick={handleStart}
                className="px-4 py-2.5 rounded-md bg-[#F1F3F5] text-[#131518] text-xs sm:text-[13px] hover:bg-white active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              >
                {t.startGame}
              </button>
              {!layout.portraitPhone && (
                <p className="mt-5 text-[11px] sm:text-xs text-zinc-400 leading-relaxed">
                  {t.startHint}
                </p>
              )}
            </div>
          )}

          {/* Paused Overlay */}
          {wasmReady && gameState === GameState.PAUSED && (
            <div className="absolute inset-0 bg-[#0B0D10]/82 backdrop-blur-[2px] flex flex-col items-center justify-center px-4 text-center">
              <h2 className="font-display text-lg sm:text-xl tracking-tight text-white mb-3">
                {t.pausedTitle}
              </h2>
              <p className="text-xs sm:text-[13px] text-zinc-300 leading-relaxed mb-6">
                {t.pausedSubtitle}
              </p>
              <div className="flex flex-col gap-3 w-full max-w-[196px]">
                <button
                  type="button"
                  onClick={handleTogglePause}
                  className="w-full px-4 py-2.5 rounded-md bg-[#F1F3F5] text-[#131518] text-xs sm:text-[13px] hover:bg-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  {t.resume}
                </button>
                <button
                  type="button"
                  onClick={handleStart}
                  className="w-full px-4 py-2.5 rounded-md border border-white/15 bg-white/5 text-zinc-200 text-xs sm:text-[13px] hover:bg-white/10 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  {t.restart}
                </button>
              </div>
            </div>
          )}

          {/* Game Over Overlay */}
          {wasmReady && gameState === GameState.GAME_OVER && (
            <div className="absolute inset-0 bg-[#0B0D10]/88 backdrop-blur-[2px] flex flex-col items-center justify-center px-4 text-center">
              <h2 className="font-display text-lg sm:text-xl tracking-tight text-white mb-3">
                {t.gameOverTitle}
              </h2>
              <p className="text-xs text-zinc-400 leading-relaxed mb-5">
                {t.formatLinesAndLevel(lines, level)}
              </p>

              <div className="w-full max-w-[228px] border-t border-b border-white/10 py-3 mb-6 space-y-3">
                <div className="flex items-baseline justify-between gap-2 text-xs">
                  <span className="text-zinc-400">{t.score}</span>
                  <span className="font-mono-tabular text-white text-right">
                    {score.toLocaleString(t.locale)}
                  </span>
                </div>
                {!layout.portraitPhone && (
                  <div className="flex items-baseline justify-between gap-2 text-xs">
                    <span className="text-zinc-400">{t.timeShort}</span>
                    <span className="font-mono-tabular text-white text-right">
                      {formatElapsedTime(elapsedMs)}
                    </span>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={handleStart}
                className="px-4 py-2.5 rounded-md bg-[#F1F3F5] text-[#131518] text-xs sm:text-[13px] hover:bg-white active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              >
                {t.playAgain}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <div className="h-dvh w-screen overflow-hidden bg-[#131518] text-[#F1F3F5] select-none flex flex-col">
      <main
        ref={stageRef}
        className={`flex-1 w-full h-full flex items-center justify-center overflow-hidden ${
          layout.portraitPhone ? 'px-1.5 py-1.5' : 'p-2 sm:p-4 lg:p-6'
        }`}
      >
        {loadError ? (
          <div className="max-w-md border border-white/10 bg-[#1B1E23] p-6 rounded-lg text-center">
            <h1 className="font-display text-sm sm:text-base text-white mb-3 leading-relaxed">
              {t.engineErrorTitle}
            </h1>
            <p className="text-xs sm:text-[13px] text-zinc-400 leading-relaxed">{loadError}</p>
          </div>
        ) : layout.portraitPhone ? (
          /* Portrait Phone Single-Column Layout: Next -> Playing Field -> Score & Level -> Touch Pad */
          <div
            className="flex flex-col items-center justify-between h-full"
            style={{ width: `${layout.portraitWidth}px`, gap: `${layout.gapPx}px` }}
          >
            {/* Shaken game stage above the stationary touch controls */}
            <div
              ref={shakeTargetRef}
              className="flex-1 min-h-0 w-full flex flex-col items-center justify-between will-change-transform"
              style={{ gap: `${layout.gapPx}px` }}
            >
              {/* 1. Compact Top Next Shape Bar + Quick Controls */}
              <header className="w-full flex items-center justify-between gap-2 px-3 py-1 bg-[#1A1D22] border border-white/[0.08] rounded-md shrink-0">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="text-xs text-zinc-300 whitespace-nowrap">{t.next}</span>
                  <div className="bg-[#121418] border border-white/[0.06] rounded p-0.5 shrink-0">
                    <NextPieceCanvas
                      nextGrid={snapshotRef.current?.nextGrid ?? null}
                      frameVersion={frameVersion}
                      size={layout.previewSize}
                    />
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {(gameState === GameState.PLAYING || gameState === GameState.PAUSED) && (
                    <>
                      <button
                        type="button"
                        onClick={handleTogglePause}
                        aria-label={gameState === GameState.PAUSED ? t.resume : t.pause}
                        className="p-2 rounded-md bg-white/[0.07] text-zinc-200 hover:text-white transition-colors cursor-pointer"
                      >
                        {gameState === GameState.PAUSED ? (
                          <Play className="w-4 h-4" />
                        ) : (
                          <Pause className="w-4 h-4" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={handleStart}
                        aria-label={t.restartAriaLabel}
                        className="p-2 rounded-md border border-white/10 text-zinc-300 hover:text-white transition-colors cursor-pointer"
                      >
                        <RotateCcw className="w-4 h-4" />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={handleToggleMute}
                    aria-label={muted ? t.unmuteAudio : t.muteAudio}
                    className="p-2 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
                  >
                    {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                  </button>
                </div>
              </header>

              {/* 2. Primary Visual Anchor: 10x20 Playing Field */}
              <div className="flex-1 min-h-0 flex items-center justify-center w-full">
                {boardElement}
              </div>

              {/* 3. Score & Level Strip (No Elapsed Time in Portrait Phone Mode) */}
              <div className="w-full flex items-center justify-between gap-4 px-3 py-1.5 bg-[#1A1D22] border border-white/[0.08] rounded-md shrink-0">
                <div className="flex items-baseline gap-2 text-xs text-zinc-300">
                  <span className="text-zinc-400">{t.levelShort}</span>
                  <span className="font-mono-tabular font-normal text-white text-sm">{level}</span>
                </div>
                <div className="flex items-baseline justify-end gap-2.5 text-right">
                  <span className="text-xs text-zinc-400">{t.score}</span>
                  <span className="font-mono-tabular text-white text-sm">
                    {score.toLocaleString(t.locale)}
                  </span>
                </div>
              </div>
            </div>

            {/* 4. Bottom Primary Input Cell: Rotate Button (Left) + Triangular Touch Pad */}
            <div className="w-full shrink-0">
              <TouchPad
                heightPx={layout.touchPadHeight}
                rotateLabel={t.rotateButton}
                ariaLabel={t.touchPadAriaLabel}
                onKeyPulse={handleTouchKeyPulse}
              />
            </div>
          </div>
        ) : (
          <div
            ref={shakeTargetRef}
            className="flex items-stretch justify-center will-change-transform"
            style={{ gap: `${layout.gapPx}px` }}
          >
            {/* Primary Anchor: 10x20 Playing Field framed by Carved Grey Marble */}
            {boardElement}

            {/* Right-Side HUD: Large Next Shape at Top, Right-Aligned Score & Elapsed Time, Controls */}
            <aside
              className="flex flex-col justify-between bg-[#1A1D22] border border-white/[0.08] rounded-md shrink-0 overflow-hidden"
              style={{
                width: `${layout.hudWidth}px`,
                padding: layout.compact ? '12px' : '20px',
              }}
              aria-label={t.hudAriaLabel}
            >
              <div className="space-y-3 sm:space-y-4">
                {/* Top Right: Large Next Shape Preview & Audio Mute Toggle */}
                <div>
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <span className="text-xs sm:text-[13px] text-zinc-300 leading-snug">
                      {t.next}
                    </span>
                    <button
                      type="button"
                      onClick={handleToggleMute}
                      aria-label={muted ? t.unmuteAudio : t.muteAudio}
                      className="p-1.5 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer shrink-0 focus-visible:outline-2 focus-visible:outline-white"
                    >
                      {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                    </button>
                  </div>
                  <div className="w-full py-2 bg-[#121418] border border-white/[0.06] rounded flex items-center justify-center">
                    <NextPieceCanvas
                      nextGrid={snapshotRef.current?.nextGrid ?? null}
                      frameVersion={frameVersion}
                      size={layout.previewSize}
                    />
                  </div>
                </div>

                {/* Primary Telemetry: Right-Aligned Score & Elapsed Time */}
                <div className="pt-3 border-t border-white/[0.07] space-y-3 text-right">
                  <div>
                    <div className="text-xs sm:text-[13px] text-zinc-400 leading-snug mb-1.5">
                      {t.score}
                    </div>
                    <div
                      className={`font-mono-tabular tracking-tight text-white leading-tight ${
                        layout.compact ? 'text-base' : 'text-lg sm:text-xl'
                      }`}
                    >
                      {score.toLocaleString(t.locale)}
                    </div>
                    <div className="mt-2 text-[11px] sm:text-xs text-zinc-400 leading-snug">
                      {t.best}{' '}
                      <span className="font-mono-tabular text-zinc-300">
                        {highScore.toLocaleString(t.locale)}
                      </span>
                    </div>
                  </div>

                  <div className="pt-3 border-t border-white/[0.07]">
                    <div className="text-xs sm:text-[13px] text-zinc-400 leading-snug mb-1.5">
                      {t.elapsedTime}
                    </div>
                    <div
                      className={`font-mono-tabular tracking-tight text-zinc-100 leading-tight ${
                        layout.compact ? 'text-sm' : 'text-base sm:text-lg'
                      }`}
                    >
                      {formatElapsedTime(elapsedMs)}
                    </div>
                  </div>
                </div>

                {/* Lines & Level */}
                <div className="pt-3 border-t border-white/[0.07] flex items-center justify-between gap-2 text-xs text-zinc-300 leading-snug">
                  <span>
                    {t.linesLabel}{' '}
                    <span className="font-mono-tabular font-normal text-white ml-1">{lines}</span>
                  </span>
                  <span className="text-zinc-600" aria-hidden="true">
                    /
                  </span>
                  <span>
                    {t.levelShort}{' '}
                    <span className="font-mono-tabular font-normal text-white ml-1">{level}</span>
                  </span>
                </div>
              </div>

              {/* Action Buttons & Keyboard Control Legend */}
              <div className="space-y-3 pt-3 border-t border-white/[0.07]">
                <div className="flex items-center gap-2">
                  {gameState === GameState.TITLE || gameState === GameState.GAME_OVER ? (
                    <button
                      type="button"
                      onClick={handleStart}
                      disabled={!wasmReady}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-md bg-[#F1F3F5] text-[#131518] text-xs sm:text-[13px] hover:bg-white transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
                    >
                      <Play className="w-3.5 h-3.5" />
                      <span>{gameState === GameState.GAME_OVER ? t.playAgain : t.startGame}</span>
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={handleTogglePause}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-md bg-white/10 text-white text-xs sm:text-[13px] hover:bg-white/15 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                      >
                        {gameState === GameState.PAUSED ? (
                          <>
                            <Play className="w-3.5 h-3.5" />
                            <span>{t.resume}</span>
                          </>
                        ) : (
                          <>
                            <Pause className="w-3.5 h-3.5" />
                            <span>{t.pause}</span>
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={handleStart}
                        aria-label={t.restartAriaLabel}
                        title={t.restartTitle}
                        className="p-2 rounded-md border border-white/10 text-zinc-300 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer shrink-0"
                      >
                        <RotateCcw className="w-4 h-4" />
                      </button>
                    </>
                  )}
                </div>

                {!layout.compact && (
                  <div className="space-y-1.5 text-[11px] sm:text-xs text-zinc-400 leading-snug">
                    <div className="flex items-center justify-between gap-2">
                      <span>{t.controls.move}</span>
                      <span className="font-mono-tabular text-[10px] text-zinc-200">
                        &lt; &gt; / A D
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span>{t.controls.rotate}</span>
                      <span className="font-mono-tabular text-[10px] text-zinc-200">^ / W</span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span>{t.controls.drop}</span>
                      <span className="font-mono-tabular text-[10px] text-zinc-200">v / S</span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span>{t.controls.hardDrop}</span>
                      <span className="font-mono-tabular text-[10px] text-zinc-200">
                        {t.controls.hardDropKey}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span>{t.controls.pauseReset}</span>
                      <span className="font-mono-tabular text-[10px] text-zinc-200">P / R</span>
                    </div>
                  </div>
                )}
              </div>
            </aside>
          </div>
        )}
      </main>
    </div>
  );
}
