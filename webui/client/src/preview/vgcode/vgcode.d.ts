// The embind binding of webui/wasm/vgcode/Binding.cpp. Enum values are libvgcode's (Types.hpp).

export type Rgb = [number, number, number];

export interface ColorRange {
  /** The values the legend lists, from the lowest. */
  values: number[];
  /** A colour per value when there are as many, else the gradient's stops from the lowest. */
  palette: Rgb[];
  logarithmic: boolean;
}

export interface Vertex {
  position: Float32Array;
  height: number;
  width: number;
  feedrate: number;
  actualFeedrate: number;
  volumetricRate: number;
  fanSpeed: number;
  temperature: number;
  gcodeId: number;
  layerId: number;
  role: number;
  type: number;
  extruderId: number;
  colorId: number;
  /** The move's time in the current time mode. */
  time: number;
  layerDuration: number;
  pressureAdvance: number;
  acceleration: number;
  jerk: number;
}

export interface VGCodeViewer {
  load(bytes: Uint8Array): void;
  loadDemo(layers: number, segments: number): void;
  /** background null: draws over the frame's content and depth. */
  render(
    view: ArrayLike<number>,
    projection: ArrayLike<number>,
    width: number,
    height: number,
    background: Rgb | null,
  ): void;
  setShadows(on: boolean): void;
  getShadows(): boolean;
  setTone(exposure: number, saturation: number): void;
  setGloss(on: boolean): void;
  setClippingPlane(a: number, b: number, c: number, d: number): void;
  getViewType(): number;
  setViewType(type: number): void;
  getLayersCount(): number;
  getLayersViewRange(): [number, number];
  setLayersViewRange(min: number, max: number): void;
  isTopLayerOnly(): boolean;
  toggleTopLayerOnly(): void;
  getViewFullRange(): [number, number];
  getViewEnabledRange(): [number, number];
  getViewVisibleRange(): [number, number];
  setViewVisibleRange(min: number, max: number): void;
  isExtrusionRoleVisible(role: number): boolean;
  toggleExtrusionRoleVisibility(role: number): void;
  isOptionVisible(option: number): boolean;
  toggleOptionVisibility(option: number): void;
  getBoundingBox(): number[];
  getTimeMode(): number;
  setTimeMode(mode: number): void;
  isSpiralVaseMode(): boolean;
  getExtrusionRoles(): number[];
  getExtrusionRoleColor(role: number): Rgb;
  getExtrusionRoleEstimatedTime(role: number): number;
  getTravelsEstimatedTime(): number;
  getOptions(): number[];
  getOptionColor(option: number): Rgb;
  getColorRange(viewType: number): ColorRange;
  getUsedExtrudersIds(): number[];
  getToolColors(): [number, number, number, number][];
  getLayersZs(): Float32Array;
  getLayersEstimatedTimes(): Float32Array;
  getMoveStops(): Uint32Array;
  getVertex(id: number): Vertex;
  getEstimatedTimeAt(id: number): number;
  getMoveLength(id: number): number;
  getVerticesCount(): number;
  getUsedCpuMemory(): number;
  getUsedGpuMemory(): number;
  getEstimatedTime(): number;
  delete(): void;
}

export interface VGCodeModule {
  VGCodeViewer: {
    new (selector: string): VGCodeViewer;
    demoBytes(layers: number, segments: number): Uint8Array;
  };
}

export default function createVGCodeModule(options?: {
  locateFile?(path: string, prefix: string): string;
}): Promise<VGCodeModule>;
