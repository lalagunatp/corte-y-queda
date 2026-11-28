import { useEffect, useRef, useState } from "react";
import { HANDLE, PreviewEngine, corners } from "../engine/preview";
import { selectDuration, useEditor } from "../store";
import { clamp, formatTime } from "../util";
import { COMPACT_QUERY, useUi } from "../ui";
import { Icon } from "./Icon";
import { importIntoProject } from "./MediaBin";

export const engineRef: { current: PreviewEngine | null } = { current: null };

export function Preview() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const project = useEditor((s) => s.project);
  const time = useEditor((s) => s.time);
  const playing = useEditor((s) => s.playing);
  const duration = useEditor(selectDuration);
  const setPlaying = useEditor((s) => s.setPlaying);
  const setTime = useEditor((s) => s.setTime);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);

  useEffect(() => {
    const engine = new PreviewEngine();
    engineRef.current = engine;
    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      const s = useEditor.getState();
      const dt = (now - last) / 1000;
      last = now;
      let t = s.time;
      if (s.playing) {
        const end = selectDuration(s);
        t = s.time + dt;
        if (t >= end) {
          t = end;
          s.setPlaying(false);
        }
        s.setTime(t);
      }
      const ctx = canvas.current?.getContext("2d");
      if (ctx) engine.render(ctx, s.project, t, s.playing, s.playing ? [] : s.selected);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  const toggle = () => {
    engineRef.current?.resumeAudio();
    if (!playing && time >= duration) setTime(0);
    setPlaying(!playing);
  };

  const empty = project.clips.length === 0;

  // La vista previa se ajusta entera al hueco disponible (contener), sea horizontal o vertical.
  const stage = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<{ w: number; h: number } | null>(null);
  // Vista ampliada: ocupa toda la ventana para ver textos y subtítulos con detalle.
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setExpanded(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded]);
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => {
      const cs = getComputedStyle(el);
      const availW = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const availH = el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
      const k = Math.min(availW / project.width, availH / project.height);
      setFit(k > 0 ? { w: Math.floor(project.width * k), h: Math.floor(project.height * k) } : null);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [project.width, project.height]);

  /** Arrastre en curso sobre la vista previa: mover un clip o cambiarle el tamaño por una esquina. */
  const drag = useRef<{
    id: string;
    mode: "move" | "resize";
    from: [number, number];
    center: [number, number];
    x: number;
    y: number;
    scale: number;
    moved: boolean;
  } | null>(null);

  const toProject = (e: React.PointerEvent<HTMLCanvasElement>): [number, number] => {
    const rect = e.currentTarget.getBoundingClientRect();
    return [((e.clientX - rect.left) / rect.width) * project.width, ((e.clientY - rect.top) / rect.height) * project.height];
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const engine = engineRef.current;
    if (playing || !engine || e.button !== 0) return;
    const pt = toProject(e);
    const s = useEditor.getState();
    const perPixel = project.width / e.currentTarget.getBoundingClientRect().width;
    const start = (id: string, mode: "move" | "resize") => {
      const clip = s.project.clips.find((c) => c.id === id);
      const box = engine.boxOf(id)?.box;
      if (!clip || !box) return;
      drag.current = {
        id,
        mode,
        from: pt,
        center: [box.x + box.w / 2, box.y + box.h / 2],
        x: clip.x,
        y: clip.y,
        scale: clip.type === "media" ? clip.scale : 1,
        moved: false,
      };
      e.currentTarget.setPointerCapture(e.pointerId);
    };
    // Primero las esquinas del clip elegido: cambian el tamaño.
    for (const id of s.selected) {
      const hit = engine.boxOf(id);
      if (hit?.media && corners(hit.box).some(([x, y]) => Math.hypot(x - pt[0], y - pt[1]) <= HANDLE * perPixel)) return start(id, "resize");
    }
    const hit = engine.clipAt(pt[0], pt[1]);
    if (!hit) return;
    // Un video que llena todo el cuadro solo se arrastra si ya está elegido: tocarlo reproduce o pausa.
    const fills = hit.box.x <= 1 && hit.box.y <= 1 && hit.box.x + hit.box.w >= project.width - 1 && hit.box.y + hit.box.h >= project.height - 1;
    if (!hit.media || !fills || s.selected.includes(hit.id)) start(hit.id, "move");
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    if (!d) return;
    const [px, py] = toProject(e);
    const s = useEditor.getState();
    if (!d.moved) {
      const perPixel = project.width / e.currentTarget.getBoundingClientRect().width;
      if (Math.hypot(px - d.from[0], py - d.from[1]) < 4 * perPixel) return;
      d.moved = true;
      s.select([d.id]);
      s.beginGesture();
    }
    if (d.mode === "move") {
      const clip = s.project.clips.find((c) => c.id === d.id);
      const limit = clip?.type === "text" ? 1 : 2;
      s.updateClip(d.id, {
        x: clamp(d.x + ((px - d.from[0]) * 2) / project.width, -limit, limit),
        y: clamp(d.y + ((py - d.from[1]) * 2) / project.height, -limit, limit),
      });
    } else {
      const k = Math.hypot(px - d.center[0], py - d.center[1]) / Math.max(1, Math.hypot(d.from[0] - d.center[0], d.from[1] - d.center[1]));
      s.updateClip(d.id, { scale: clamp(d.scale * k, 0.05, 4) });
    }
  };

  /** Tocar un clip lo elige (un texto se abre para editarlo); tocar en otro sitio reproduce o pausa. */
  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    const d = drag.current;
    drag.current = null;
    const s = useEditor.getState();
    if (d?.moved) return s.endGesture();
    if (!d) return toggle();
    s.select([d.id]);
    const clip = s.project.clips.find((c) => c.id === d.id);
    const isSubtitle = s.project.tracks.find((t) => t.id === clip?.trackId)?.role === "subtitles";
    if (isSubtitle) useUi.getState().editSubtitle(d.id);
    else if (window.matchMedia(COMPACT_QUERY).matches) useUi.getState().setSheet("edit");
  };

  const onPointerCancel = () => {
    if (drag.current?.moved) useEditor.getState().endGesture();
    drag.current = null;
  };

  return (
    <section className={`preview ${expanded ? "expanded" : ""}`}>
      <div className="stage" ref={stage}>
        <canvas
          ref={canvas}
          width={project.width}
          height={project.height}
          style={fit ? { width: fit.w, height: fit.h } : { visibility: "hidden" }}
          className={empty ? undefined : "editable"}
          onPointerDown={empty ? undefined : onPointerDown}
          onPointerMove={empty ? undefined : onPointerMove}
          onPointerUp={empty ? undefined : onPointerUp}
          onPointerCancel={empty ? undefined : onPointerCancel}
        />
        {empty && (
          <div className="welcome">
            <h2 className="welcome-title">¡Empecemos!</h2>
            <p className="lead-muted">Elige los videos, fotos o música que quieras usar.</p>
            <button className="primary big" onClick={() => picker.current?.click()}>
              <Icon name="upload" size={20} /> Elegir archivos
            </button>
            <p className="muted small">También puedes arrastrarlos a esta ventana.</p>
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              accept="video/*,image/*,audio/*"
              onChange={(e) => {
                const files = e.target.files ? [...e.target.files] : [];
                e.target.value = "";
                // Al empezar, todo lo que se elige va directo al video, en orden.
                void importIntoProject(files, { placeInVideo: true });
              }}
            />
          </div>
        )}
      </div>
      <div className="transport">
        <div className="history">
          <button className="history-btn" onClick={() => useEditor.getState().undo()} disabled={!canUndo} title="Deshacer el último cambio (Ctrl+Z)">
            <Icon name="undo" size={16} />
            <span>Deshacer</span>
          </button>
          <button className="history-btn" onClick={() => useEditor.getState().redo()} disabled={!canRedo} title="Rehacer (Ctrl+Y)">
            <Icon name="redo" size={16} />
            <span>Rehacer</span>
          </button>
        </div>
        <div className="playback">
        <button className="ghost" onClick={() => setTime(0)} title="Ir al inicio (Inicio)" aria-label="Ir al inicio">
          <Icon name="start" size={16} />
        </button>
        <button className="ghost" onClick={() => setTime(time - 1)} title="Atrás 1 segundo (←)" aria-label="Atrás 1 segundo">
          <Icon name="back" size={16} />
        </button>
        <button className="play" onClick={toggle} disabled={empty} title="Reproducir / pausar (Espacio)" aria-label={playing ? "Pausar" : "Reproducir"}>
          <Icon name={playing ? "pause" : "play"} size={18} />
        </button>
        <button className="ghost" onClick={() => setTime(time + 1)} title="Adelante 1 segundo (→)" aria-label="Adelante 1 segundo">
          <Icon name="forward" size={16} />
        </button>
        <button className="ghost" onClick={() => setTime(duration)} title="Ir al final (Fin)" aria-label="Ir al final">
          <Icon name="end" size={16} />
        </button>
        </div>
        <div className="view">
          <span className="timecode">
            {formatTime(time, project.fps).slice(0, 5)} / {formatTime(duration, project.fps).slice(0, 5)}
          </span>
          <button
            className="ghost expand"
            onClick={() => setExpanded(!expanded)}
            title={expanded ? "Volver (Esc)" : "Ver el video en grande"}
            aria-label={expanded ? "Volver" : "Ampliar"}
            disabled={empty}
          >
            <Icon name={expanded ? "minimize" : "maximize"} size={16} />
          </button>
        </div>
      </div>
    </section>
  );
}
