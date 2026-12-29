import clip from './walkCycle.json';

export interface GaitPose {
  leftForward: number; leftLift: number; leftPitch: number;
  rightForward: number; rightLift: number; rightPitch: number;
  pelvisY: number; pelvisRoll: number; twist: number; armSwing: number;
}
export const STANCE_END = clip.stanceEnd;
export function cyclePhase(phase: number) { return ((phase / (Math.PI * 2)) % 1 + 1) % 1; }

function sample(points: number[][], t: number) {
  for (let i = 1; i < points.length; i++) if (t <= points[i][0]) {
    const [a, x] = points[i - 1], [b, y] = points[i];
    return x + (y - x) * Math.max(0, Math.min(1, (t - a) / Math.max(1e-6, b - a)));
  }
  return points[points.length - 1][1];
}

export function authoredGait(phase: number): GaitPose {
  const left = cyclePhase(phase), right = (left + 0.5) % 1;
  return {
    leftForward: sample(clip.forward, left), leftLift: sample(clip.lift, left), leftPitch: sample(clip.pitch, left),
    rightForward: sample(clip.forward, right), rightLift: sample(clip.lift, right), rightPitch: sample(clip.pitch, right),
    pelvisY: sample(clip.pelvisY, left), pelvisRoll: sample(clip.pelvisRoll, left),
    twist: sample(clip.twist, left), armSwing: sample(clip.armSwing, left),
  };
}