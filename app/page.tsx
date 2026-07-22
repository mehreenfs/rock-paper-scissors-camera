"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { HandLandmarker, HandLandmarkerResult } from "@mediapipe/tasks-vision";
import { FilesetResolver } from "@mediapipe/tasks-vision";

type Move = "rock" | "paper" | "scissors";
type GameState = "idle" | "countdown" | "resolving" | "win" | "lose" | "tie" | "camera-error";

const MOVES: Record<Move, { label: string; icon: string; color: string }> = {
  rock: { label: "Rock", icon: "✊", color: "#ff6b4a" },
  paper: { label: "Paper", icon: "✋", color: "#3dd6c6" },
  scissors: { label: "Scissors", icon: "✌", color: "#f6c453" },
};

const INITIAL_SCORE = { you: 0, computer: 0 };

function winner(player: Move, computer: Move): "win" | "lose" | "tie" {
  if (player === computer) return "tie";
  if ((player === "rock" && computer === "scissors") || (player === "paper" && computer === "rock") || (player === "scissors" && computer === "paper")) return "win";
  return "lose";
}

function classifyHand(result: HandLandmarkerResult): Move | null {
  const hand = result.landmarks?.[0];
  if (!hand || hand.length < 21) return null;
  const extended = [8, 12, 16, 20].map((tip, index) => hand[tip].y < hand[[6, 10, 14, 18][index]].y - 0.04);
  const count = extended.filter(Boolean).length;
  if (count === 0) return "rock";
  if (count >= 3) return "paper";
  if (extended[0] && extended[1] && !extended[2] && !extended[3]) return "scissors";
  return null;
}

export default function Home() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const landmarkerRef = useRef<HandLandmarker | null>(null);
  const animationRef = useRef<number | null>(null);
  const roundComputerRef = useRef<Move>("rock");
  const stableMoveRef = useRef<{ move: Move | null; frames: number }>({ move: null, frames: 0 });
  const [state, setState] = useState<GameState>("idle");
  const [count, setCount] = useState(3);
  const [playerMove, setPlayerMove] = useState<Move | null>(null);
  const [computerMove, setComputerMove] = useState<Move | null>(null);
  const [computerPreview, setComputerPreview] = useState<Move>("rock");
  const [score, setScore] = useState(INITIAL_SCORE);
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraMessage, setCameraMessage] = useState("Camera is off");

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (animationRef.current) cancelAnimationFrame(animationRef.current);
  }, []);

  const detect = useCallback(function frame() {
    const video = videoRef.current;
    const landmarker = landmarkerRef.current;
    if (!video || !landmarker || video.readyState < 2) return;
    const result = landmarker.detectForVideo(video, performance.now());
    const detected = classifyHand(result);
    if (detected === stableMoveRef.current.move) stableMoveRef.current.frames += 1;
    else stableMoveRef.current = { move: detected, frames: detected ? 1 : 0 };
    if (state === "countdown" && detected && stableMoveRef.current.frames >= 8) {
      setPlayerMove(detected);
      setState("resolving");
    }
    animationRef.current = requestAnimationFrame(frame);
  }, [state]);

  useEffect(() => {
    let mounted = true;
    async function setup() {
      try {
        const vision = await FilesetResolver.forVisionTasks("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm");
        const landmarker = await (await import("@mediapipe/tasks-vision")).HandLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task", delegate: "GPU" },
          runningMode: "VIDEO",
          numHands: 1,
        });
        if (mounted) landmarkerRef.current = landmarker;
      } catch {
        if (mounted) setCameraMessage("Hand tracking is unavailable");
      }
    }
    setup();
    return () => { mounted = false; stopCamera(); landmarkerRef.current?.close(); };
  }, [stopCamera]);

  useEffect(() => {
    if (cameraReady && state === "countdown") {
      animationRef.current = requestAnimationFrame(detect);
      return () => { if (animationRef.current) cancelAnimationFrame(animationRef.current); };
    }
  }, [cameraReady, state, detect]);

  useEffect(() => {
    if (state !== "resolving" || !playerMove) return;
    const move = roundComputerRef.current;
    setComputerMove(move);
    const outcome = winner(playerMove, move);
    setScore((current) => ({ you: current.you + (outcome === "win" ? 1 : 0), computer: current.computer + (outcome === "lose" ? 1 : 0) }));
    const timer = window.setTimeout(() => setState(outcome), 550);
    return () => window.clearTimeout(timer);
  }, [state, playerMove]);

  const startCamera = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: 720, height: 540 }, audio: false });
      streamRef.current = stream;
      if (videoRef.current) { videoRef.current.srcObject = stream; await videoRef.current.play(); }
      setCameraReady(true);
      setCameraMessage("Camera ready");
    } catch {
      setCameraReady(false);
      setState("camera-error");
      setCameraMessage("Camera access was not available");
    }
  };

  const startRound = useCallback(() => {
    const nextComputerMove = (Object.keys(MOVES) as Move[])[Math.floor(Math.random() * 3)];
    roundComputerRef.current = nextComputerMove;
    setComputerPreview(nextComputerMove);
    stableMoveRef.current = { move: null, frames: 0 };
    setPlayerMove(null);
    setComputerMove(null);
    setCount(3);
    setState("countdown");
    [2, 1, 0].forEach((value, index) => window.setTimeout(() => setCount(value), (index + 1) * 800));
  }, []);

  useEffect(() => {
    if (state !== "tie") return;
    const timer = window.setTimeout(() => startRound(), 1600);
    return () => window.clearTimeout(timer);
  }, [state, startRound]);

  const chooseMove = (move: Move) => { setPlayerMove(move); setState("resolving"); };
  const reset = () => { setScore(INITIAL_SCORE); setPlayerMove(null); setComputerMove(null); setState("idle"); };
  const resultLabel = state === "win" ? "You win!" : state === "lose" ? "Computer wins" : state === "tie" ? "Tie — again!" : "";
  const isPlaying = ["countdown", "resolving"].includes(state);

  return (
    <main className="arcade-shell">
      <div className="grain" aria-hidden="true" />
      <header className="topbar">
        <div className="brand"><span className="brand-mark">✦</span><span>ROSHAMBO</span></div>
        <div className="privacy-pill"><span className="live-dot" /> CAMERA STAYS ON YOUR DEVICE</div>
      </header>

      <section className="hero-copy"><p className="eyebrow">A HAND-TO-HAND SHOWDOWN</p><h1>Show me<br /><em>what you’ve got.</em></h1><p className="subcopy">The camera reads your hand. The computer picks its move.<br />Make your choice on “shoot!”</p></section>

      <section className="game-grid">
        <div className="camera-card">
          <div className="card-label"><span>PLAYER CAM</span><span className={cameraReady ? "signal active" : "signal"}>{cameraReady ? "LIVE" : "OFFLINE"}</span></div>
          <div className="camera-window">
            <video ref={videoRef} muted playsInline aria-label="Your mirrored camera preview" />
            {!cameraReady && <div className="camera-placeholder"><div className="camera-icon">◉</div><strong>{cameraMessage}</strong><span>We only use your camera to read your hand.</span></div>}
            {cameraReady && state === "countdown" && <div className="scan-line" aria-hidden="true" />}
            {state === "countdown" && <div className="countdown"><span>{count > 0 ? count : "SHOOT!"}</span></div>}
          </div>
          <div className="camera-footer"><span className="gesture-status"><span className="status-dot" />{state === "countdown" ? "Hold your move" : cameraReady ? "Ready when you are" : "Camera needed for hand play"}</span>{!cameraReady && <button className="text-button" onClick={startCamera}>Turn camera on ↗</button>}</div>
        </div>

        <div className={`arena-card ${state}`}>
          <div className="score-row"><div><span className="score-label">YOU</span><strong>{score.you.toString().padStart(2, "0")}</strong></div><div className="versus">VS</div><div className="computer-score"><span className="score-label">CPU</span><strong>{score.computer.toString().padStart(2, "0")}</strong></div></div>
          <div className="arena-content">
            {state === "idle" && <><div className="arena-symbol">✊ <span>✋</span> ✌</div><h2>Ready to throw?</h2><p>Start the camera, then make a hand sign when the countdown hits shoot.</p><button className="primary-button" onClick={() => { if (!cameraReady) startCamera(); startRound(); }}>Start a round <span>→</span></button></>}
            {state === "camera-error" && <><div className="arena-symbol">☝</div><h2>Camera taking a break?</h2><p>No problem. Pick your move below and keep the showdown going.</p><div className="manual-grid">{(Object.keys(MOVES) as Move[]).map((move) => <button key={move} className="move-button" onClick={() => chooseMove(move)}><span>{MOVES[move].icon}</span>{MOVES[move].label}</button>)}</div></>}
            {isPlaying && state !== "countdown" && <><div className="versus-display"><MoveDisplay move={playerMove} label="YOU" /><div className="versus-burst">VS</div><MoveDisplay move={computerMove || computerPreview} label="CPU" /></div><h2>{state === "resolving" ? "Locking it in…" : ""}</h2></>}
            {["win", "lose", "tie"].includes(state) && <><div className="versus-display"><MoveDisplay move={playerMove} label="YOU" /><div className="versus-burst">VS</div><MoveDisplay move={computerMove} label="CPU" /></div><div className="result-copy"><span className="result-kicker">ROUND RESULT</span><h2>{resultLabel}</h2>{state !== "tie" && <p>{state === "win" ? "That was a clean throw." : "Good game. Run it back?"}</p>}</div>{state !== "tie" && <button className="primary-button" onClick={startRound}>Play again <span>→</span></button>}</>}
          </div>
          {state === "win" && <div className="confetti" aria-hidden="true">✦　•　✧　•　✦</div>}
        </div>
      </section>

      <section className="manual-section"><div><p className="eyebrow">NO CAMERA? NO WORRIES.</p><h3>Choose your move manually.</h3></div><div className="manual-grid">{(Object.keys(MOVES) as Move[]).map((move) => <button key={move} className="move-button" onClick={() => chooseMove(move)} disabled={isPlaying || ["win", "lose", "tie"].includes(state)}><span>{MOVES[move].icon}</span>{MOVES[move].label}<small>{move === "rock" ? "✊" : move === "paper" ? "✋" : "✌"}</small></button>)}</div></section>
      <footer><span>ROSHAMBO / 001</span><button className="reset-button" onClick={reset}>Reset score ↺</button><span>PLAY FAIR. PLAY LOUD.</span></footer>
    </main>
  );
}

function MoveDisplay({ move, label }: { move: Move | null; label: string }) {
  return <div className="move-display"><span className="score-label">{label}</span><div className="move-orb" style={{ borderColor: move ? MOVES[move].color : "#34323b" }}>{move ? MOVES[move].icon : "?"}</div><span>{move ? MOVES[move].label : "Waiting"}</span></div>;
}
