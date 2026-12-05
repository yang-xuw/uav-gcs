import { appendAppLog } from '../../../../store/useAppLogStore';
import { packLine, splitCoordinate, type LineGeometry } from './lineGeometry';
import { LINE_FRAGMENT_SHADER, LINE_VERTEX_SHADER } from './shaders';

export interface GpuLine extends LineGeometry { buffer: WebGLBuffer; capacity: number; }
type Uniform = 'uMin' | 'uScale' | 'uSize' | 'uHalfWidth' | 'uColor';

/** Shared offscreen surface. Each chart composites it into its existing canvas. */
export class WebglLineRenderer {
  readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  readonly clients = new Set<() => void>();
  private program: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private uniforms = {} as Record<Uniform, WebGLUniformLocation>;
  private buffers = new Set<WebGLBuffer>();
  private colors = new Map<string, [number, number, number]>();
  private limits = [0, 0];
  private failed = false;
  private disposed = false;
  private width = 0;
  private height = 0;

  constructor(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext) {
    this.canvas = canvas;
    this.gl = gl;
    canvas.addEventListener('webglcontextlost', this.contextLost);
  }

  initialize(): void {
    const { gl } = this;
    const program = gl.createProgram();
    if (!program) throw new Error('Could not create a WebGL program.');
    this.program = program;
    const shaders: WebGLShader[] = [];
    try {
      for (const [type, source] of [[gl.VERTEX_SHADER, LINE_VERTEX_SHADER], [gl.FRAGMENT_SHADER, LINE_FRAGMENT_SHADER]] as const) {
        const shader = gl.createShader(type);
        if (!shader) throw new Error('Could not create a WebGL shader.');
        shaders.push(shader);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
      }
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error([gl.getProgramInfoLog(program), ...shaders.map(shader => gl.getShaderInfoLog(shader))].filter(Boolean).join('\n'));
      }
    } finally {
      shaders.forEach(shader => gl.deleteShader(shader));
    }
    for (const name of ['uMin', 'uScale', 'uSize', 'uHalfWidth', 'uColor'] as const) {
      const location = gl.getUniformLocation(program, name);
      if (location === null) throw new Error(`Missing shader uniform: ${name}`);
      this.uniforms[name] = location;
    }
    this.vao = gl.createVertexArray();
    if (!this.vao) throw new Error('Could not create a WebGL vertex array.');
    gl.bindVertexArray(this.vao);
    gl.enableVertexAttribArray(0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribDivisor(0, 1);
    gl.vertexAttribDivisor(1, 1);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 0);
    const viewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array;
    const texture = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    this.limits = [Math.min(viewport[0], texture), Math.min(viewport[1], texture)];
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    const device = gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER) as string;
    appendAppLog({ level: 'info', scope: 'plot', message: `WebGL 2 curve renderer ready: ${device}` });
  }

  get available(): boolean { return !this.failed && !this.disposed; }

  private contextLost = (event: Event): void => {
    event.preventDefault();
    if (this.failed || this.disposed) return;
    this.failed = true;
    appendAppLog({ level: 'warn', scope: 'plot', message: 'WebGL context lost; plots switched to Canvas.' });
    [...this.clients].forEach(notify => notify());
  };

  /** Packs `order` (every point when omitted) into `previous`'s buffer when given. */
  upload(xs: number[], ys: (number | null)[], spanGaps: boolean, previous?: GpuLine, order?: readonly number[]): GpuLine {
    const { gl } = this;
    const { vertices, ...geometry } = packLine(xs, ys, spanGaps, order);
    const buffer = previous?.buffer ?? gl.createBuffer();
    if (!buffer) throw new Error('Could not allocate a WebGL buffer.');
    this.buffers.add(buffer);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    let capacity = previous?.capacity ?? 0;
    try {
      if (vertices.byteLength > capacity || vertices.byteLength < capacity / 4) {
        capacity = 2 ** Math.ceil(Math.log2(Math.max(16, vertices.byteLength)));
        gl.bufferData(gl.ARRAY_BUFFER, capacity, gl.DYNAMIC_DRAW);
        // Check allocations, not every frame: getError can synchronize with the GPU.
        if (gl.getError() !== gl.NO_ERROR) throw new Error('WebGL buffer allocation failed.');
      }
      if (vertices.length) gl.bufferSubData(gl.ARRAY_BUFFER, 0, vertices);
      return { ...geometry, buffer, capacity };
    } catch (error) {
      this.deleteLine({ buffer });
      throw error;
    }
  }

  deleteLine(line: Pick<GpuLine, 'buffer'>): void {
    if (this.buffers.delete(line.buffer)) this.gl.deleteBuffer(line.buffer);
  }

  begin(width: number, height: number): void {
    const { gl, canvas } = this;
    if (!this.available || gl.isContextLost()) throw new Error('WebGL is unavailable.');
    if (width > this.limits[0] || height > this.limits[1]) throw new Error('Chart size exceeds WebGL surface limits.');
    // Grow only, so differently sized charts do not reallocate the shared surface every frame.
    if (canvas.width < width) canvas.width = width;
    if (canvas.height < height) canvas.height = height;
    this.width = width;
    this.height = height;
    gl.viewport(0, 0, width, height);
    gl.scissor(0, 0, width, height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.uniform2f(this.uniforms.uSize, width, height);
  }

  draw(line: GpuLine, x: { min: number; max: number }, y: { min: number; max: number }, color: string, width: number, alpha: number): void {
    const { runs } = line;
    if (!runs.length || width <= 0 || alpha <= 0) return;
    const { gl, uniforms } = this;
    const [xh, xl] = splitCoordinate(x.min - line.origin[0]);
    const [yh, yl] = splitCoordinate(y.min - line.origin[1]);
    const scaleX = Math.fround(this.width / (x.max - x.min));
    const scaleY = Math.fround(this.height / (y.max - y.min));
    if (![scaleX, scaleY].every(value => Number.isFinite(value) && value > 0)) throw new Error('Axis range exceeds WebGL precision.');
    // Finite source coordinates can still overflow after a very large zoom.
    const pixelExtentX = (line.extent[0] + Math.abs(x.min - line.origin[0])) * scaleX;
    const pixelExtentY = (line.extent[1] + Math.abs(y.min - line.origin[1])) * scaleY;
    if (!Number.isFinite(Math.fround(2 * Math.hypot(pixelExtentX, pixelExtentY)))) throw new Error('Zoom range exceeds WebGL precision.');
    let rgb = this.colors.get(color);
    if (!rgb) {
      if (!/^#[\da-f]{6}$/i.test(color)) throw new Error(`Unsupported curve color: ${color}`);
      rgb = [1, 3, 5].map(offset => parseInt(color.slice(offset, offset + 2), 16) / 255) as [number, number, number];
      this.colors.set(color, rgb);
    }
    gl.uniform4f(uniforms.uMin, xh, xl, yh, yl);
    gl.uniform2f(uniforms.uScale, scaleX, scaleY);
    gl.uniform1f(uniforms.uHalfWidth, width / 2);
    gl.uniform4f(uniforms.uColor, ...rgb, alpha);
    gl.bindBuffer(gl.ARRAY_BUFFER, line.buffer);
    for (const run of runs) {
      gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 16, run.first * 16);
      gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 16, (run.first + 1) * 16);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, run.count);
    }
  }

  composite(context: CanvasRenderingContext2D, left: number, top: number): void {
    context.save();
    context.globalAlpha = 1;
    context.drawImage(this.canvas, 0, this.canvas.height - this.height, this.width, this.height, left, top, this.width, this.height);
    context.restore();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.canvas.removeEventListener('webglcontextlost', this.contextLost);
    this.buffers.forEach(buffer => this.gl.deleteBuffer(buffer));
    this.buffers.clear();
    this.gl.deleteVertexArray(this.vao);
    this.gl.deleteProgram(this.program);
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
    this.canvas.width = this.canvas.height = 1;
  }
}

export interface RendererLease { renderer: WebglLineRenderer; release: () => void; }
let shared: WebglLineRenderer | null = null;
let unavailable = false;

export function acquireWebglRenderer(onUnavailable: () => void): RendererLease | null {
  if (unavailable || typeof WebGL2RenderingContext === 'undefined') return null;
  if (!shared) {
    const canvas = document.createElement('canvas');
    try {
      const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: true });
      if (!gl) throw new Error('WebGL 2 context creation failed.');
      shared = new WebglLineRenderer(canvas, gl);
      shared.initialize();
    } catch (error) {
      shared?.dispose();
      shared = null;
      unavailable = true;
      appendAppLog({ level: 'warn', scope: 'plot', message: `Using Canvas curves: ${String(error)}` });
      return null;
    }
  }
  const renderer = shared;
  if (!renderer.available) return null;
  renderer.clients.add(onUnavailable);
  return { renderer, release: () => {
    renderer.clients.delete(onUnavailable);
    if (!renderer.clients.size) {
      renderer.dispose();
      if (shared === renderer) shared = null;
    }
  } };
}
