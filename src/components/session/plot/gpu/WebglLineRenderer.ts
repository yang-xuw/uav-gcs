import { appendAppLog } from '../../../../store/useAppLogStore';
import { packLine, splitCoordinate, type LineGeometry } from './lineGeometry';
import { CORE_INSET, LINE_CORE_FRAGMENT_SHADER, LINE_CORE_VERTEX_SHADER, LINE_FRAGMENT_SHADER, LINE_VERTEX_SHADER } from './shaders';

export interface GpuLine extends LineGeometry { buffer: WebGLBuffer; capacity: number; }
type Uniform = 'uMin' | 'uScale' | 'uSize' | 'uHalfWidth' | 'uColor';
interface LineProgram { program: WebGLProgram; uniforms: Record<Uniform, WebGLUniformLocation>; }

/**
 * Shared offscreen surface. Each chart composites it into its existing canvas.
 *
 * A curve has one colour, and its segments blend with premultiplied alpha, so once one of
 * its segments covers a pixel fully at full opacity, no later segment of that curve can
 * change it. Opaque curves first draw the band each segment covers fully into the depth
 * buffer, then the antialiased strokes with a depth test: the GPU rejects fragments of
 * pixels already covered before shading or blending them. Without this, a noise cloud
 * blends thousands of segments into the same pixels one after another.
 */
export class WebglLineRenderer {
  readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  readonly clients = new Set<() => void>();
  private stroke: LineProgram | null = null;
  private core: LineProgram | null = null;
  private depth = false;
  private vao: WebGLVertexArrayObject | null = null;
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

  private link(vertexSource: string, fragmentSource: string): LineProgram {
    const { gl } = this;
    const program = gl.createProgram();
    if (!program) throw new Error('Could not create a WebGL program.');
    const shaders: WebGLShader[] = [];
    try {
      for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]] as const) {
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
      const uniforms = {} as Record<Uniform, WebGLUniformLocation>;
      for (const name of ['uMin', 'uScale', 'uSize', 'uHalfWidth', 'uColor'] as const) {
        const location = gl.getUniformLocation(program, name);
        if (location === null) throw new Error(`Missing shader uniform: ${name}`);
        uniforms[name] = location;
      }
      return { program, uniforms };
    } catch (error) {
      gl.deleteProgram(program);
      throw error;
    } finally {
      shaders.forEach(shader => gl.deleteShader(shader));
    }
  }

  initialize(): void {
    const { gl } = this;
    this.stroke = this.link(LINE_VERTEX_SHADER, LINE_FRAGMENT_SHADER);
    this.core = this.link(LINE_CORE_VERTEX_SHADER, LINE_CORE_FRAGMENT_SHADER);
    // Without a depth buffer every stroke is still drawn correctly, only without rejection.
    this.depth = gl.getContextAttributes()?.depth === true;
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
    gl.depthFunc(gl.LESS);
    gl.clearColor(0, 0, 0, 0);
    gl.clearDepth(1);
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
  upload(xs: number[], ys: (number | null)[], spanGaps: boolean, previous?: GpuLine, order?: ArrayLike<number>): GpuLine {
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
        // Not DYNAMIC_DRAW: ANGLE's D3D11 backend can then keep the buffer where the GPU
        // reads it several times slower, which dominated drawing millions of segments.
        gl.bufferData(gl.ARRAY_BUFFER, capacity, gl.STATIC_DRAW);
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
    gl.bindVertexArray(this.vao);
  }

  draw(line: GpuLine, x: { min: number; max: number }, y: { min: number; max: number }, color: string, width: number, alpha: number): void {
    const { runs } = line;
    if (!runs.length || width <= 0 || alpha <= 0) return;
    const { gl } = this;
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
    const pass = ({ program, uniforms }: LineProgram) => {
      gl.useProgram(program);
      gl.uniform4f(uniforms.uMin, xh, xl, yh, yl);
      gl.uniform2f(uniforms.uScale, scaleX, scaleY);
      gl.uniform2f(uniforms.uSize, this.width, this.height);
      gl.uniform1f(uniforms.uHalfWidth, width / 2);
      gl.uniform4f(uniforms.uColor, ...rgb, alpha);
      for (const run of runs) {
        gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 16, run.first * 16);
        gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 16, (run.first + 1) * 16);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, run.count);
      }
    };
    gl.bindBuffer(gl.ARRAY_BUFFER, line.buffer);
    // Only an opaque stroke covers pixels fully, and only one wider than the antialiased edge has a core.
    if (this.depth && alpha >= 1 && width / 2 > CORE_INSET) {
      // Each curve rejects only its own covered pixels; it still draws over earlier curves.
      gl.depthMask(true);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      pass(this.core!);
      gl.depthMask(false);
      gl.enable(gl.BLEND);
    } else {
      gl.disable(gl.DEPTH_TEST);
    }
    pass(this.stroke!);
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
    for (const linked of [this.stroke, this.core]) if (linked) this.gl.deleteProgram(linked.program);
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
      const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, depth: true, stencil: false, premultipliedAlpha: true });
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
