import { expect, it, vi } from 'vitest';
import { RendererFactory } from '../src/renderer-factory.js';

const renderer = vi.hoisted(() => ({
  initialize: vi.fn(),
  destroy: vi.fn(),
  render: vi.fn(),
}));

vi.mock('@procharting/utils', () => ({
  Platform: { isWebGPUSupported: () => true, isWebGL2Supported: () => true },
}));
vi.mock('@procharting/webgpu', () => ({ WebGPURenderer: vi.fn(() => renderer) }));
vi.mock('@procharting/webgl', () => ({ WebGL2Renderer: vi.fn(() => renderer) }));

it.each(['webgpu', 'webgl2'] as const)('disposes a %s renderer that finishes after destroy', async (type) => {
  vi.clearAllMocks();
  let finish!: () => void;
  renderer.initialize.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
  const wrapper = RendererFactory.create(type);
  const ready = wrapper.initialize({} as HTMLCanvasElement);
  await vi.waitFor(() => expect(renderer.initialize).toHaveBeenCalledOnce());
  wrapper.destroy();
  finish();
  await ready;
  wrapper.render({} as Parameters<typeof wrapper.render>[0]);
  wrapper.destroy();
  expect(renderer.render).not.toHaveBeenCalled();
  expect(renderer.destroy).toHaveBeenCalledOnce();
});
