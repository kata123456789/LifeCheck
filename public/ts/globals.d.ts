// Types for the UMD libraries loaded from CDNs in index.html. Only the parts
// LifeCheck uses are declared. Each may be missing (offline venue Wi-Fi), so
// they are optional on `window` and the code falls back when they are absent.

export interface Point { x: number; y: number }

export interface FaceDetection {
  detection: { box: { width: number; height: number }; score: number };
  landmarks: { positions: Point[] };
}
export interface FaceWithExpressions extends FaceDetection { expressions?: Record<string, number> }
export interface FaceWithDescriptor extends FaceDetection { descriptor: Float32Array }

type Net = { loadFromUri(url: string): Promise<void> };
/** We always pass a canvas holding one frozen video frame (see liveness.ts grabFrame). */
export type FaceInput = HTMLCanvasElement;

export interface FaceApi {
  nets: { tinyFaceDetector: Net; faceLandmark68Net: Net; faceExpressionNet: Net; faceRecognitionNet: Net };
  TinyFaceDetectorOptions: new (o: { inputSize: number; scoreThreshold: number }) => object;
  detectAllFaces(input: FaceInput, options: object): {
    withFaceLandmarks(): { withFaceExpressions(): Promise<FaceWithExpressions[]> };
  };
  detectSingleFace(input: FaceInput, options: object): {
    withFaceLandmarks(): { withFaceDescriptor(): Promise<FaceWithDescriptor | undefined> };
  };
  detectFaceLandmarks(input: FaceInput): Promise<unknown>;
  computeFaceDescriptor(input: FaceInput): Promise<unknown>;
}

// MediaPipe Tasks Vision (ESM, imported dynamically in liveness.ts).
export interface MpLandmark { x: number; y: number; z: number }
export interface MpFaceResult {
  faceLandmarks: MpLandmark[][];
  faceBlendshapes?: { categories: { categoryName: string; score: number }[] }[];
}
export interface MpFaceLandmarker {
  detectForVideo(video: HTMLVideoElement, timestampMs: number): MpFaceResult;
}
export interface MpVision {
  FilesetResolver: { forVisionTasks(wasmBase: string): Promise<unknown> };
  FaceLandmarker: { createFromOptions(fileset: unknown, options: object): Promise<MpFaceLandmarker> };
}

export interface Lucide {
  icons: Record<string, unknown>;
  createElement(node: unknown): SVGElement;
}

export interface QRCodeCtor {
  new (el: HTMLElement, options: { text: string; width: number; height: number; correctLevel: number }): object;
  CorrectLevel: { L: number; M: number; Q: number; H: number };
}

declare global {
  interface Window {
    faceapi?: FaceApi;
    lucide?: Lucide;
    QRCode?: QRCodeCtor;
  }
}
