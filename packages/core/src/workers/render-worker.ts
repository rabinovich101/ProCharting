/// <reference lib="webworker" />

import type { WorkerMessage, WorkerResponse } from '@procharting/utils';

declare const self: DedicatedWorkerGlobalScope;

type WorkerGPUAdapter = {
  requestDevice(): Promise<unknown>;
};

type WorkerGPU = {
  requestAdapter(): Promise<WorkerGPUAdapter | null>;
  getPreferredCanvasFormat(): string;
};

type WorkerNavigator = Navigator & {
  gpu?: WorkerGPU;
};

type WorkerGPUCanvasContext = {
  configure(options: {
    device: unknown;
    format: string;
    alphaMode: 'premultiplied';
  }): void;
};

// OffscreenCanvas for rendering
let offscreenCanvas: OffscreenCanvas | null = null;
let renderContext: WorkerGPUCanvasContext | WebGL2RenderingContext | null = null;
let renderer: 'webgpu' | 'webgl2' | null = null;

self.addEventListener('message', (event: MessageEvent<WorkerMessage>) => {
  void handleMessage(event);
});

async function handleMessage(event: MessageEvent<WorkerMessage>): Promise<void> {
  const { id, type, data, transfer } = event.data;
  
  try {
    let result: unknown;
    
    switch (type) {
      case 'init':
        result = await handleInit(data, transfer);
        break;
      case 'render':
        result = handleRender(data);
        break;
      case 'resize':
        result = handleResize(data);
        break;
      default:
        throw new Error(`Unknown message type: ${type}`);
    }
    
    const response: WorkerResponse = {
      id,
      type: 'success',
      data: result,
    };
    
    self.postMessage(response);
  } catch (error) {
    const response: WorkerResponse = {
      id,
      type: 'error',
      data: null,
      error: error as Error,
    };
    
    self.postMessage(response);
  }
}

async function handleInit(data: unknown, transfer?: Transferable[]): Promise<void> {
  const rendererType = readRecord(data)['rendererType'];
  if (rendererType !== 'webgpu' && rendererType !== 'webgl2') {
    throw new TypeError('Unknown renderer type');
  }
  
  const canvas = transfer?.[0];
  if (!canvas) {
    throw new Error('No canvas transferred');
  }
  
  offscreenCanvas = canvas as OffscreenCanvas;
  renderer = rendererType;
  
  if (renderer === 'webgpu') {
    await initWebGPU();
  } else if (renderer === 'webgl2') {
    initWebGL2();
  }
}

async function initWebGPU(): Promise<void> {
  const gpu = (navigator as WorkerNavigator).gpu;
  if (!gpu) {
    throw new Error('WebGPU not supported in worker');
  }
  
  const adapter = await gpu.requestAdapter();
  if (!adapter) {
    throw new Error('No WebGPU adapter found');
  }
  
  const device = await adapter.requestDevice();

  const canvas = offscreenCanvas;
  if (!canvas) {
    throw new Error('Renderer canvas not initialized');
  }
  const context = canvas.getContext('webgpu') as WorkerGPUCanvasContext | null;
  if (!context) {
    throw new Error('Failed to get WebGPU context');
  }
  
  const format = gpu.getPreferredCanvasFormat();
  context.configure({
    device,
    format,
    alphaMode: 'premultiplied',
  });
  
  renderContext = context;
}

function initWebGL2(): void {
  const canvas = offscreenCanvas;
  if (!canvas) {
    throw new Error('Renderer canvas not initialized');
  }
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: true,
    stencil: false,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: false,
    premultipliedAlpha: true,
    desynchronized: true,
  });
  
  if (!gl) {
    throw new Error('Failed to get WebGL2 context');
  }
  
  renderContext = gl;
}

function handleRender(data: unknown): void {
  if (!renderContext || !offscreenCanvas) {
    throw new Error('Renderer not initialized');
  }
  
  const scene = readRecord(data)['scene'];
  
  if (renderer === 'webgpu') {
    renderWebGPU(scene);
  } else if (renderer === 'webgl2') {
    renderWebGL2(scene);
  }
}

function renderWebGPU(_scene: unknown): void {
  // TODO: Implement WebGPU rendering in worker
  // This would require porting the WebGPU renderer to work with OffscreenCanvas
}

function renderWebGL2(_scene: unknown): void {
  const gl = renderContext as WebGL2RenderingContext;
  
  // Clear
  gl.clearColor(0.1, 0.1, 0.1, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  
  // TODO: Implement WebGL2 rendering in worker
  // This would require porting the WebGL2 renderer to work with OffscreenCanvas
}

function handleResize(data: unknown): void {
  const record = readRecord(data);
  const width = readNumberField(record, 'width');
  const height = readNumberField(record, 'height');
  
  if (offscreenCanvas) {
    offscreenCanvas.width = width;
    offscreenCanvas.height = height;
  }
}

function readRecord(data: unknown): Record<string, unknown> {
  if (typeof data !== 'object' || data === null) {
    throw new TypeError('Worker message data must be an object');
  }
  return data as Record<string, unknown>;
}

function readNumberField(data: Record<string, unknown>, field: string): number {
  const value = data[field];
  if (typeof value !== 'number') {
    throw new TypeError(`Worker message field ${field} must be a number`);
  }
  return value;
}
