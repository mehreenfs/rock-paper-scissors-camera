"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { FilesetResolver, GestureRecognizer, type GestureRecognizerResult } from "@mediapipe/tasks-vision";

type Move = "rock" | "paper" | "scissors";
type GameState = "idle" | "camera-starting" | "countdown" | "awaiting-gesture" | "resolving" | "win" | "lose" | "tie" | "camera-error";
type FeedbackTone = "neutral" | "good" | "warning";
type LiveRead = { candidate: Move | null; confidence: number; stability: number; message: string; tone: FeedbackTone };
type Point3D = { x: number; y: number; z: number };

const MOVES: Record<Move, { label: string; icon: string; color: string }> = {
  rock: { label: "Rock", icon: "✊", color: "#ff6b4a" },
  paper: { label: "Paper", icon: "✋", color: "#3dd6c6" },
  scissors: { label: "Scissors", icon: "✌", color: "#f6c453" },
};
const INITIAL_SCORE = { you: 0, computer: 0 };
const STABLE_FRAME_TARGET = 9;
const MIN_CONFIDENCE = 0.65;
const EMPTY_READ: LiveRead = { candidate: null, confidence: 0, stability: 0, message: "Show your hand after SHOOT!", tone: "neutral" };

function randomMove(): Move { return (Object.keys(MOVES) as Move[])[Math.floor(Math.random() * 3)]; }
function winner(player: Move, computer: Move): "win" | "lose" | "tie" {
  if (player === computer) return "tie";
  if ((player === "rock" && computer === "scissors") || (player === "paper" && computer === "rock") || (player === "scissors" && computer === "paper")) return "win";
  return "lose";
}
function distance(a: Point3D, b: Point3D) { return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z); }
function jointAngle(a: Point3D, b: Point3D, c: Point3D) {
  const first = { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
  const second = { x: c.x - b.x, y: c.y - b.y, z: c.z - b.z };
  const length = Math.hypot(first.x, first.y, first.z) * Math.hypot(second.x, second.y, second.z);
  if (!length) return 0;
  const cosine = Math.max(-1, Math.min(1, (first.x * second.x + first.y * second.y + first.z * second.z) / length));
  return Math.acos(cosine) * (180 / Math.PI);
}
function isStraightFinger(hand: Point3D[], mcp: number, pip: number, dip: number, tip: number) {
  const pipAngle = jointAngle(hand[mcp], hand[pip], hand[dip]);
  const dipAngle = jointAngle(hand[pip], hand[dip], hand[tip]);
  const pathLength = distance(hand[mcp], hand[pip]) + distance(hand[pip], hand[dip]) + distance(hand[dip], hand[tip]);
  return pipAngle > 150 && dipAngle > 145 && distance(hand[mcp], hand[tip]) / pathLength > 0.78;
}
function classifyByJointAngles(hand: Point3D[] | undefined): { move: Move; confidence: number } | null {
  if (!hand || hand.length < 21) return null;
  const fingers = [
    isStraightFinger(hand, 5, 6, 7, 8),
    isStraightFinger(hand, 9, 10, 11, 12),
    isStraightFinger(hand, 13, 14, 15, 16),
    isStraightFinger(hand, 17, 18, 19, 20),
  ];
  const straightCount = fingers.filter(Boolean).length;
  if (!fingers[0] && !fingers[1] && !fingers[2] && !fingers[3]) return { move: "rock", confidence: 0.84 };
  if (fingers[0] && fingers[1] && !fingers[2] && !fingers[3]) return { move: "scissors", confidence: 0.88 };
  if (straightCount >= 3) return { move: "paper", confidence: straightCount === 4 ? 0.9 : 0.72 };
  return null;
}
function readGesture(result: GestureRecognizerResult): { move: Move | null; confidence: number; handSeen: boolean } {
  const gesture = result.gestures?.[0]?.[0];
  const moveByGesture: Record<string, Move> = { Closed_Fist: "rock", Open_Palm: "paper", Victory: "scissors" };
  const trainedMove = gesture ? moveByGesture[gesture.categoryName] ?? null : null;
  const trainedConfidence = gesture?.score ?? 0;
  const geometry = classifyByJointAngles(result.worldLandmarks?.[0]);
  if (trainedMove && trainedConfidence >= 0.72) return { move: trainedMove, confidence: trainedConfidence, handSeen: Boolean(result.landmarks?.[0]) };
  if (geometry) return { move: geometry.move, confidence: geometry.confidence, handSeen: true };
  return { move: trainedMove, confidence: trainedConfidence, handSeen: Boolean(result.landmarks?.[0]) };
}

export default function Home() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recognizerRef = useRef<GestureRecognizer | null>(null);
  const animationRef = useRef<number | null>(null);
  const timersRef = useRef<number[]>([]);
  const roundComputerRef = useRef<Move>("rock");
  const stableMoveRef = useRef<{ move: Move | null; frames: number }>({ move: null, frames: 0 });
  const [state, setState] = useState<GameState>("idle");
  const [count, setCount] = useState(3);
  const [playerMove, setPlayerMove] = useState<Move | null>(null);
  const [computerMove, setComputerMove] = useState<Move | null>(null);
  const [computerPreview, setComputerPreview] = useState<Move>("rock");
  const [score, setScore] = useState(INITIAL_SCORE);
  const [cameraReady, setCameraReady] = useState(false);
  const [modelReady, setModelReady] = useState(false);
  const [cameraMessage, setCameraMessage] = useState("Camera is off");
  const [liveRead, setLiveRead] = useState<LiveRead>(EMPTY_READ);

  const clearRoundTimers = useCallback(() => { timersRef.current.forEach((timer) => window.clearTimeout(timer)); timersRef.current = []; }, []);
  const stopCamera = useCallback(() => { streamRef.current?.getTracks().forEach((track) => track.stop()); streamRef.current = null; if (animationRef.current) cancelAnimationFrame(animationRef.current); }, []);
  const startRound = useCallback(() => {
    clearRoundTimers();
    const nextComputerMove = randomMove();
    roundComputerRef.current = nextComputerMove;
    setComputerPreview(nextComputerMove);
    setPlayerMove(null); setComputerMove(null); setLiveRead(EMPTY_READ);
    stableMoveRef.current = { move: null, frames: 0 };
    setCount(3); setState("countdown");
    timersRef.current = [
      window.setTimeout(() => setCount(2), 800),
      window.setTimeout(() => setCount(1), 1600),
      window.setTimeout(() => setCount(0), 2400),
      window.setTimeout(() => { setLiveRead({ ...EMPTY_READ, message: "Looking for a clear sign…" }); setState("awaiting-gesture"); }, 3000),
    ];
  }, [clearRoundTimers]);

  const detect = useCallback(function frame() {
    const video = videoRef.current;
    const recognizer = recognizerRef.current;
    if (!video || !recognizer || video.readyState < 2) return;
    const gesture = readGesture(recognizer.recognizeForVideo(video, performance.now()));
    const isCapturing = state === "awaiting-gesture";
    if (!gesture.handSeen) {
      stableMoveRef.current = { move: null, frames: 0 };
      if (isCapturing) setLiveRead({ candidate: null, confidence: 0, stability: 0, message: "Move your hand into the frame", tone: "warning" });
    } else if (!gesture.move) {
      stableMoveRef.current = { move: null, frames: 0 };
      if (isCapturing) setLiveRead({ candidate: null, confidence: 0, stability: 0, message: "I can see your hand — try Rock, Paper, or Scissors", tone: "warning" });
    } else if (gesture.confidence < MIN_CONFIDENCE) {
      stableMoveRef.current = { move: gesture.move, frames: 0 };
      if (isCapturing) setLiveRead({ candidate: gesture.move, confidence: gesture.confidence, stability: 0, message: "Turn your hand slightly toward the camera", tone: "warning" });
    } else {
      const previous = stableMoveRef.current;
      stableMoveRef.current = { move: gesture.move, frames: previous.move === gesture.move ? previous.frames + 1 : 1 };
      const stability = Math.min(1, stableMoveRef.current.frames / STABLE_FRAME_TARGET);
      if (isCapturing) {
        setLiveRead({ candidate: gesture.move, confidence: gesture.confidence, stability, message: stability < 1 ? `Got ${MOVES[gesture.move].label} — hold steady` : `${MOVES[gesture.move].label} locked in!`, tone: stability < 1 ? "neutral" : "good" });
        if (stableMoveRef.current.frames >= STABLE_FRAME_TARGET) { setPlayerMove(gesture.move); setState("resolving"); }
      }
    }
    animationRef.current = requestAnimationFrame(frame);
  }, [state]);

  useEffect(() => {
    let mounted = true;
    async function setupRecognizer() {
      try {
        const vision = await FilesetResolver.forVisionTasks("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm");
        const recognizer = await GestureRecognizer.createFromOptions(vision, {
          baseOptions: { modelAssetPath: "https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task", delegate: "GPU" },
          runningMode: "VIDEO", numHands: 1, minHandDetectionConfidence: 0.55, minHandPresenceConfidence: 0.55, minTrackingConfidence: 0.55,
          cannedGesturesClassifierOptions: { scoreThreshold: 0.5 },
        });
        if (mounted) { recognizerRef.current = recognizer; setModelReady(true); }
      } catch { if (mounted) setCameraMessage("Hand tracking is unavailable right now"); }
    }
    setupRecognizer();
    return () => { mounted = false; clearRoundTimers(); stopCamera(); recognizerRef.current?.close(); };
  }, [clearRoundTimers, stopCamera]);

  useEffect(() => {
    if (cameraReady && ["countdown", "awaiting-gesture"].includes(state)) {
      animationRef.current = requestAnimationFrame(detect);
      return () => { if (animationRef.current) cancelAnimationFrame(animationRef.current); };
    }
  }, [cameraReady, detect, state]);
  useEffect(() => {
    if (state !== "resolving" || !playerMove) return;
    const move = roundComputerRef.current;
    setComputerMove(move);
    const outcome = winner(playerMove, move);
    setScore((current) => ({ you: current.you + (outcome === "win" ? 1 : 0), computer: current.computer + (outcome === "lose" ? 1 : 0) }));
    const timer = window.setTimeout(() => setState(outcome), 650);
    return () => window.clearTimeout(timer);
  }, [playerMove, state]);
  useEffect(() => { if (state !== "tie") return; const timer = window.setTimeout(startRound, 1600); return () => window.clearTimeout(timer); }, [startRound, state]);

  const startCamera = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: 720, height: 540 }, audio: false });
      streamRef.current = stream;
      if (videoRef.current) { videoRef.current.srcObject = stream; await videoRef.current.play(); }
      setCameraReady(true); setCameraMessage("Camera ready"); return true;
    } catch { setCameraReady(false); setState("camera-error"); setCameraMessage("Camera access was not available"); return false; }
  };
  const beginCameraRound = async () => {
    if (!modelReady) { setState("camera-starting"); setCameraMessage("Warming up the hand reader…"); return; }
    if (!cameraReady) { setState("camera-starting"); const started = await startCamera(); if (!started) return; }
    startRound();
  };
  const chooseMove = (move: Move) => {
    clearRoundTimers();
    if (state !== "awaiting-gesture") { const nextComputerMove = randomMove(); roundComputerRef.current = nextComputerMove; setComputerPreview(nextComputerMove); }
    setPlayerMove(move); setLiveRead({ ...EMPTY_READ, candidate: move, message: `${MOVES[move].label} selected`, tone: "good" }); setState("resolving");
  };
  const reset = () => { clearRoundTimers(); setScore(INITIAL_SCORE); setPlayerMove(null); setComputerMove(null); setLiveRead(EMPTY_READ); setState("idle"); };

  const isActiveRound = state === "countdown" || state === "awaiting-gesture";
  const canTapMove = state === "idle" || state === "awaiting-gesture" || state === "camera-error" || state === "camera-starting";
  const resultLabel = state === "win" ? "You win!" : state === "lose" ? "Computer wins" : state === "tie" ? "Tie — again!" : "";

  return <main className="arcade-shell">
    <div className="grain" aria-hidden="true" />
    <header className="topbar"><div className="brand"><span className="brand-mark">✦</span><span>ROSHAMBO</span></div><div className="privacy-pill"><span className="live-dot" /> CAMERA STAYS ON YOUR DEVICE</div></header>
    <section className="hero-copy"><p className="eyebrow">A HAND-TO-HAND SHOWDOWN</p><h1>Show me<br /><em>what you&apos;ve got.</em></h1><p className="subcopy">Use your hand or tap a move. No restart needed if the camera misses a sign.</p></section>
    <section className="game-grid">
      <div className="camera-card"><div className="card-label"><span>PLAYER CAM</span><span className={cameraReady ? "signal active" : "signal"}>{cameraReady ? "LIVE" : "OFFLINE"}</span></div><div className="camera-window"><video ref={videoRef} muted playsInline aria-label="Your mirrored camera preview" />{!cameraReady && <div className="camera-placeholder"><div className="camera-icon">◉</div><strong>{cameraMessage}</strong><span>We only use your camera to read your hand.</span></div>}{cameraReady && isActiveRound && <div className="scan-line" aria-hidden="true" />}{state === "countdown" && <div className="countdown"><span>{count > 0 ? count : "SHOOT!"}</span></div>}{state === "awaiting-gesture" && <div className={`camera-read ${liveRead.tone}`}><span>{liveRead.candidate ? MOVES[liveRead.candidate].icon : "⌁"}</span><strong>{liveRead.message}</strong></div>}</div><div className="camera-footer"><span className="gesture-status"><span className="status-dot" />{state === "awaiting-gesture" ? liveRead.message : state === "countdown" ? "Get your move ready" : cameraReady ? "Ready when you are" : "Camera needed for hand play"}</span>{!cameraReady && <button className="text-button" onClick={beginCameraRound} disabled={state === "camera-starting"}>{state === "camera-starting" ? "Getting ready…" : "Turn camera on ↗"}</button>}</div></div>
      <div className={`arena-card ${state}`}><div className="score-row"><div><span className="score-label">YOU</span><strong>{score.you.toString().padStart(2, "0")}</strong></div><div className="versus">VS</div><div className="computer-score"><span className="score-label">CPU</span><strong>{score.computer.toString().padStart(2, "0")}</strong></div></div><div className="arena-content">
        {state === "idle" && <><div className="arena-symbol">✊ <span>✋</span> ✌</div><h2>Ready to throw?</h2><p>On SHOOT, hold your sign briefly. We&apos;ll wait for a confident read — or you can tap a move instead.</p><button className="primary-button" onClick={beginCameraRound} disabled={!modelReady}>{modelReady ? "Start a round" : "Warming up…"} <span>→</span></button></>}
        {state === "camera-starting" && <><div className="arena-symbol">◌</div><h2>Getting your camera ready</h2><p>One moment — then we&apos;ll start the round automatically.</p></>}
        {state === "camera-error" && <><div className="arena-symbol">☝</div><h2>Camera taking a break?</h2><p>No problem. Choose a move below and keep the showdown going.</p><button className="text-button retry-camera" onClick={beginCameraRound}>Try camera again ↗</button></>}
        {isActiveRound && <LiveCapture read={liveRead} count={count} waiting={state === "awaiting-gesture"} />}
        {state === "resolving" && <><div className="versus-display"><MoveDisplay move={playerMove} label="YOU" /><div className="versus-burst">VS</div><MoveDisplay move={computerPreview} label="CPU" /></div><h2>Locked in…</h2></>}
        {["win", "lose", "tie"].includes(state) && <><div className="versus-display"><MoveDisplay move={playerMove} label="YOU" /><div className="versus-burst">VS</div><MoveDisplay move={computerMove} label="CPU" /></div><div className="result-copy"><span className="result-kicker">ROUND RESULT</span><h2>{resultLabel}</h2>{state !== "tie" && <p>{state === "win" ? "That was a clean throw." : "Good game. Run it back?"}</p>}</div>{state !== "tie" && <button className="primary-button" onClick={startRound}>Play again <span>→</span></button>}</>}
      </div>{state === "win" && <div className="confetti" aria-hidden="true">✦　•　✧　•　✦</div>}</div>
    </section>
    <section className="manual-section"><div><p className="eyebrow">NO CAMERA? NO WORRIES.</p><h3>Choose your move manually.</h3></div><div className="manual-grid">{(Object.keys(MOVES) as Move[]).map((move) => <button key={move} className="move-button" onClick={() => chooseMove(move)} disabled={!canTapMove}><span>{MOVES[move].icon}</span>{MOVES[move].label}</button>)}</div></section>
    <footer><span>ROSHAMBO / 002</span><button className="reset-button" onClick={reset}>Reset score ↺</button><span>PLAY FAIR. PLAY LOUD.</span></footer>
  </main>;
}

function LiveCapture({ read, count, waiting }: { read: LiveRead; count: number; waiting: boolean }) {
  const move = read.candidate;
  return <div className="capture-stage"><span className="result-kicker">{waiting ? "LIVE HAND CHECK" : "COUNTDOWN"}</span><div className={`capture-orb ${read.tone}`} style={{ "--progress": `${Math.round(read.stability * 100)}%` } as React.CSSProperties}>{move ? MOVES[move].icon : waiting ? "⌁" : count}</div><h2>{waiting ? read.message : "Get your sign ready"}</h2><p>{waiting ? move ? "Keep it steady for a moment." : "We'll keep looking — no need to restart." : "We only lock in after SHOOT!"}</p>{waiting && <><div className="confidence-meter" aria-label={`${Math.round(read.stability * 100)} percent stable`}><span style={{ width: `${Math.round(read.stability * 100)}%` }} /></div><span className="choose-instead">Or choose a move below ↓</span></>}</div>;
}
function MoveDisplay({ move, label }: { move: Move | null; label: string }) { return <div className="move-display"><span className="score-label">{label}</span><div className="move-orb" style={{ borderColor: move ? MOVES[move].color : "#34323b" }}>{move ? MOVES[move].icon : "?"}</div><span>{move ? MOVES[move].label : "Waiting"}</span></div>; }
