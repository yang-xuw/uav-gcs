import { afterEach, beforeEach, expect, it, vi } from 'vitest';

function context() {
  const gl = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, LINK_STATUS: 3, MAX_VIEWPORT_DIMS: 4, MAX_TEXTURE_SIZE: 5,
    RENDERER: 6, ARRAY_BUFFER: 7, STATIC_DRAW: 8, NO_ERROR: 0, FLOAT: 9, TRIANGLES: 10,
    BLEND: 11, ONE: 12, ONE_MINUS_SRC_ALPHA: 13, SCISSOR_TEST: 14, COLOR_BUFFER_BIT: 15,
    DEPTH_TEST: 16, DEPTH_BUFFER_BIT: 17, LESS: 18,
    createProgram: vi.fn(() => ({})), createShader: vi.fn(() => ({})), shaderSource: vi.fn(), compileShader: vi.fn(),
    attachShader: vi.fn(), linkProgram: vi.fn(), getProgramParameter: vi.fn(() => true), getProgramInfoLog: vi.fn(),
    getShaderInfoLog: vi.fn(), deleteShader: vi.fn(), getUniformLocation: vi.fn(() => ({})),
    createVertexArray: vi.fn(() => ({})), bindVertexArray: vi.fn(), enableVertexAttribArray: vi.fn(), vertexAttribDivisor: vi.fn(),
    enable: vi.fn(), disable: vi.fn(), blendFunc: vi.fn(), clearColor: vi.fn(), clearDepth: vi.fn(),
    depthFunc: vi.fn(), depthMask: vi.fn(), getContextAttributes: vi.fn(() => ({ depth: true })),
    getParameter: vi.fn((key: number) => key === 4 ? new Int32Array([8192, 8192]) : key === 5 ? 8192 : 'test GPU'),
    getExtension: vi.fn((name: string) => name === 'WEBGL_lose_context' ? { loseContext } : null),
    createBuffer: vi.fn(() => ({})), bindBuffer: vi.fn(), bufferData: vi.fn(), bufferSubData: vi.fn(), getError: vi.fn(() => 0),
    deleteBuffer: vi.fn(), isContextLost: vi.fn(() => false), viewport: vi.fn(), scissor: vi.fn(), clear: vi.fn(),
    useProgram: vi.fn(), uniform2f: vi.fn(), uniform4f: vi.fn(), uniform1f: vi.fn(), vertexAttribPointer: vi.fn(),
    drawArraysInstanced: vi.fn(), deleteVertexArray: vi.fn(), deleteProgram: vi.fn(),
  };
  return gl;
}
const loseContext = vi.fn();

beforeEach(() => { vi.resetModules(); vi.stubGlobal('WebGL2RenderingContext', class {}); loseContext.mockClear(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function fixture() {
  const gl = context();
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(gl as unknown as WebGL2RenderingContext);
  const { acquireWebglRenderer } = await import('@src/components/session/plot/gpu/WebglLineRenderer');
  return { gl, getContext, acquireWebglRenderer };
}

it('shares one context across charts, retains buffers and releases resources after the last chart', async () => {
  const { gl, getContext, acquireWebglRenderer } = await fixture();
  const first = acquireWebglRenderer(vi.fn())!;
  const second = acquireWebglRenderer(vi.fn())!;
  expect(first.renderer).toBe(second.renderer);
  expect(getContext).toHaveBeenCalledOnce();
  const line = first.renderer.upload([0, 1, 2], [1, 2, 3], true);
  const updated = first.renderer.upload([0, 1, 2], [3, 2, 1], true, line);
  expect(updated.buffer).toBe(line.buffer);
  expect(gl.bufferData).toHaveBeenCalledExactlyOnceWith(gl.ARRAY_BUFFER, 64, gl.STATIC_DRAW);
  expect(gl.bufferSubData).toHaveBeenCalledTimes(2);
  first.renderer.begin(800, 400);
  first.renderer.draw(updated, { min: 0, max: 2 }, { min: 0, max: 4 }, '#22d3ee', 1.6, 1);
  expect(gl.drawArraysInstanced).toHaveBeenCalledWith(gl.TRIANGLES, 0, 6, 2);
  second.renderer.begin(400, 200);
  const destination = { save: vi.fn(), restore: vi.fn(), drawImage: vi.fn(), globalAlpha: 0.5 };
  second.renderer.composite(destination as unknown as CanvasRenderingContext2D, 50, 10);
  expect(destination.drawImage).toHaveBeenCalledWith(second.renderer.canvas, 0, 200, 400, 200, 50, 10, 400, 200);
  first.release();
  expect(gl.deleteProgram).not.toHaveBeenCalled();
  second.release();
  expect(gl.deleteProgram).toHaveBeenCalledTimes(2);
  expect(gl.deleteBuffer).toHaveBeenCalledWith(line.buffer);
  expect(loseContext).toHaveBeenCalledOnce();
});

it('rejects covered pixels for opaque strokes wider than the antialiased edge', async () => {
  const { gl, acquireWebglRenderer } = await fixture();
  const programs = gl.createProgram.mock.results.length;
  const lease = acquireWebglRenderer(vi.fn())!;
  const [stroke, core] = gl.createProgram.mock.results.slice(programs).map(result => result.value);
  const line = lease.renderer.upload([0, 1, 2], [1, 2, 3], true);
  lease.renderer.begin(400, 200);
  const calls = () => gl.useProgram.mock.calls.map(([program]) => program === core ? 'core' : program === stroke ? 'stroke' : '?');

  lease.renderer.draw(line, { min: 0, max: 2 }, { min: 0, max: 4 }, '#22d3ee', 1.6, 1);
  expect(calls()).toEqual(['core', 'stroke']);
  expect(gl.drawArraysInstanced).toHaveBeenCalledTimes(2);
  // The depth clear happens with writes enabled, before the core pass; strokes only test.
  const order = (mock: { mock: { invocationCallOrder: number[] } }) => mock.mock.invocationCallOrder;
  expect(gl.depthMask.mock.calls).toEqual([[true], [false]]);
  expect(order(gl.depthMask)[0]).toBeLessThan(order(gl.clear).at(-1)!);
  expect(gl.clear).toHaveBeenLastCalledWith(gl.DEPTH_BUFFER_BIT);
  expect(gl.enable).toHaveBeenCalledWith(gl.DEPTH_TEST);

  // Translucent or thin strokes never cover a pixel fully: one pass without the depth test.
  for (const [width, alpha] of [[1.6, 0.6], [1, 1]]) {
    gl.useProgram.mockClear();
    gl.disable.mockClear();
    lease.renderer.draw(line, { min: 0, max: 2 }, { min: 0, max: 4 }, '#22d3ee', width, alpha);
    expect(calls()).toEqual(['stroke']);
    expect(gl.disable).toHaveBeenCalledWith(gl.DEPTH_TEST);
  }
  lease.release();
  expect(gl.deleteProgram).toHaveBeenCalledWith(stroke);
  expect(gl.deleteProgram).toHaveBeenCalledWith(core);
});

it('draws every stroke without rejection when the context has no depth buffer', async () => {
  const { gl, acquireWebglRenderer } = await fixture();
  gl.getContextAttributes.mockReturnValue({ depth: false });
  const lease = acquireWebglRenderer(vi.fn())!;
  const line = lease.renderer.upload([0, 1, 2], [1, 2, 3], true);
  lease.renderer.begin(400, 200);
  lease.renderer.draw(line, { min: 0, max: 2 }, { min: 0, max: 4 }, '#22d3ee', 3, 1);
  expect(gl.drawArraysInstanced).toHaveBeenCalledOnce();
  expect(gl.disable).toHaveBeenCalledWith(gl.DEPTH_TEST);
  lease.release();
});

it('notifies every chart on context loss and permits a fresh context after teardown', async () => {
  const { acquireWebglRenderer, getContext } = await fixture();
  const notifyFirst = vi.fn();
  const notifySecond = vi.fn();
  const first = acquireWebglRenderer(notifyFirst)!;
  const second = acquireWebglRenderer(notifySecond)!;
  const event = new Event('webglcontextlost', { cancelable: true });
  first.renderer.canvas.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(notifyFirst).toHaveBeenCalledOnce();
  expect(notifySecond).toHaveBeenCalledOnce();
  expect(first.renderer.available).toBe(false);
  expect(acquireWebglRenderer(vi.fn())).toBeNull();
  first.release(); second.release();
  const fresh = acquireWebglRenderer(vi.fn())!;
  expect(getContext).toHaveBeenCalledTimes(2);
  fresh.release();
});

it('cleans up a failed shader and avoids retrying initialization for every chart', async () => {
  const { gl, getContext, acquireWebglRenderer } = await fixture();
  gl.getProgramParameter.mockReturnValue(false);
  expect(acquireWebglRenderer(vi.fn())).toBeNull();
  expect(acquireWebglRenderer(vi.fn())).toBeNull();
  expect(gl.deleteShader).toHaveBeenCalledTimes(2);
  expect(gl.deleteProgram).toHaveBeenCalledOnce();
  expect(gl.deleteProgram).toHaveBeenCalledWith(gl.createProgram.mock.results[0].value);
  expect(getContext).toHaveBeenCalledOnce();
});

it('rejects failed allocations and oversized surfaces for the caller to fall back', async () => {
  const { gl, acquireWebglRenderer } = await fixture();
  const lease = acquireWebglRenderer(vi.fn())!;
  gl.getError.mockReturnValue(1285);
  expect(() => lease.renderer.upload([0, 1], [1, 2], true)).toThrow('allocation failed');
  expect(gl.deleteBuffer).toHaveBeenCalledOnce();
  expect(() => lease.renderer.begin(9000, 100)).toThrow('surface limits');
  lease.release();
});

it('rejects a zoom that would overflow GPU coordinates instead of drawing missing segments', async () => {
  const { acquireWebglRenderer } = await fixture();
  const lease = acquireWebglRenderer(vi.fn())!;
  const line = lease.renderer.upload([0, 1e30], [0, 1], true);
  lease.renderer.begin(400, 200);
  expect(() => lease.renderer.draw(line, { min: 0, max: 1e-12 }, { min: 0, max: 1 }, '#22d3ee', 1.6, 1)).toThrow('Zoom range');
  const opposite = lease.renderer.upload([0, 2e35, -2e35], [0, 1, 2], true);
  expect(() => lease.renderer.draw(opposite, { min: 0, max: 0.4 }, { min: 0, max: 2 }, '#22d3ee', 1.6, 1)).toThrow('Zoom range');
  lease.release();
});
