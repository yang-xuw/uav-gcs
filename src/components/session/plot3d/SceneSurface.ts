import { ACESFilmicToneMapping, WebGLRenderer, type Camera, type Scene } from 'three';
import { appendAppLog } from '../../../store/useAppLogStore';

interface Client { changed: (error: string | null) => void; }
let shared: SceneSurface | null = null;

/** One WebGL context for all 3D charts, with a separate scene/camera per chart. */
export class SceneSurface {
  private renderer: WebGLRenderer;
  private clients = new Set<Client>();
  private lost = false;
  private width = 1;
  private height = 1;

  private constructor() {
    this.renderer = new WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(1);
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.setScissorTest(true);
    this.renderer.domElement.addEventListener('webglcontextlost', this.onLost);
    this.renderer.domElement.addEventListener('webglcontextrestored', this.onRestored);
    appendAppLog({ level: 'info', scope: 'plot', message: '3D scene renderer ready (WebGL).' });
  }

  static acquire(changed: Client['changed']): { surface: SceneSurface; release: () => void } {
    shared ??= new SceneSurface();
    const surface = shared;
    const client = { changed };
    surface.clients.add(client);
    if (surface.lost) changed('3D graphics context was lost. Waiting for recovery…');
    return { surface, release: () => {
      if (!surface.clients.delete(client) || surface.clients.size) return;
      surface.renderer.domElement.removeEventListener('webglcontextlost', surface.onLost);
      surface.renderer.domElement.removeEventListener('webglcontextrestored', surface.onRestored);
      surface.renderer.dispose();
      surface.renderer.forceContextLoss();
      if (shared === surface) shared = null;
    } };
  }

  private onLost = (event: Event): void => {
    event.preventDefault(); this.lost = true;
    this.clients.forEach(client => client.changed('3D graphics context was lost. Waiting for recovery…'));
  };
  private onRestored = (): void => {
    this.lost = false;
    this.clients.forEach(client => client.changed(null));
  };

  draw(scene: Scene, camera: Camera, context: CanvasRenderingContext2D, width: number, height: number): void {
    if (this.lost) return;
    if (width > this.width || height > this.height) {
      this.width = Math.max(this.width, width); this.height = Math.max(this.height, height);
      this.renderer.setSize(this.width, this.height, false);
    }
    this.renderer.setViewport(0, 0, width, height);
    this.renderer.setScissor(0, 0, width, height);
    this.renderer.render(scene, camera);
    context.clearRect(0, 0, width, height);
    context.drawImage(this.renderer.domElement, 0, this.height - height, width, height, 0, 0, width, height);
  }
}
