/**
 * WOMB video motion capture: import { analyzeVideo, solveSequence, LiveMocap } from 'womb/mocap.js'.
 * Video -> MediaPipe 3D landmarks -> bone rotations for any humanoid rig -> grounded, foot-locked AnimationClip.
 */
export { MocapSolver, solveSequence, makeLoop, toWomb, clipToJSON, clipFromJSON, LM, POSE_EDGES } from './mocap/solver.js';
export { analyzeVideo, loadPoseLandmarker, LiveMocap, OneEuro, drawLandmarks } from './mocap/capture.js';
