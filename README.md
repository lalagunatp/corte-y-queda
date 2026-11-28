# Corte y Queda

Editor de vídeo **local, gratuito y sin marca de agua**, para el navegador y para Windows (Tauri).

Es un proyecto original. No contiene código, recursos ni marcas de CapCut o ByteDance. Su arquitectura
se inspira en lo que hacen los editores modernos en el navegador (WebCodecs, Web Audio, IA local)
y sus prioridades salen de las quejas más repetidas de los usuarios de editores gratuitos:

| Queja frecuente de los usuarios | Respuesta en Corte y Queda |
| --- | --- |
| Funciones que eran gratis pasan a "Pro" | Todo está incluido; no hay niveles de pago. |
| Exportación bloqueada o con marca de agua | Exporta MP4 hasta 4K, sin marca de agua ni límites. |
| Términos que dan licencia sobre tu contenido; subida a la nube | Sin cuenta ni servidor: los archivos y el proyecto se quedan en tu equipo (IndexedDB). |
| Funciones distintas entre web y escritorio | Una sola base de código para las dos versiones. |
| Subtítulos automáticos de pago o en la nube | Whisper corre en tu equipo (WebGPU o WASM). |
| Voces de narración de pago o en la nube | Voces Piper que corren en tu equipo, sin límite de uso. |
| Edición poco precisa | Atajos profesionales (J/K/L, S, flechas por fotograma), imán, deshacer ilimitado (200 pasos). |

## Funciones

- Importar vídeo, audio e imágenes (botón o arrastrar y soltar).
- Música de fondo desde el equipo o desde bibliotecas gratuitas (Pixabay Music, Mixkit, YouTube Audio
  Library, Free Music Archive, Incompetech, ccMixter, Uppbeat), con notas sobre sus licencias.
- Interfaz minimalista adaptada a PC, tablet y celular (paneles laterales o hojas inferiores).
- Línea de tiempo multipista (vídeo, audio y texto): mover, recortar por los bordes, dividir, duplicar, eliminar, imán.
- Vista previa en tiempo real con volumen, fundidos, velocidad (0,25×–4×), escala, posición, rotación,
  opacidad, brillo, contraste y saturación.
- Texto con color, fondo, negrita, posición y fundidos.
- **Recortar** fotos y videos por cada borde, o en cuadrado, horizontal o vertical con un toque;
  forma normal, con esquinas redondeadas o en **círculo** (ideal para una foto de perfil).
- **Borde** de color, **sombra** y **animación de entrada** (crecer, rebote o desde un lado).
- **Imágenes y videos encima del video** (logos, stickers, picture-in-picture): «Encima del video»
  los pone chicos en una esquina, en su propia fila; en la vista previa se arrastran para moverlos
  y se tira de sus esquinas para cambiarles el tamaño.
- Transiciones: superpón dos clips en la misma pista y usa fundido de salida y de entrada.
- Formatos 16:9, 9:16, 1:1 y 4:5; 24–60 fps.
- **Editor de subtítulos**: lista de líneas con texto, inicio y fin editables; añadir en el cabezal,
  ajustar inicio/fin al cabezal, estilo común (tamaño, color, fondo, posición) e importación/exportación
  `.srt` (también lee `.vtt`). Los subtítulos se graban en el MP4 exportado.
- **Subtítulos automáticos** con Whisper local (tiny, base o small) y división en líneas legibles,
  que después se corrigen en el editor de subtítulos.
- **Narración con varias voces** (Piper, en el equipo): una voz lee los subtítulos en su momento o el
  texto que escribas, con otra voz por frase o por parte si hablan varios personajes. Voces de España,
  México y Argentina, velocidad lenta/normal/rápida y opción de crear los subtítulos del texto escrito.
  Las voces van en su propia pista de audio y se graban en el MP4; cada voz se descarga una sola vez.
- **Limpieza de voz**: paso alto, paso bajo, realce de presencia y compresor.
- Exportación MP4 (H.264 + AAC) con WebCodecs, de 480p a 4K.
- Autoguardado local del proyecto y de los medios.

## Uso

Requisitos: Node.js 20 o superior. Para la versión web: Chrome o Edge (WebCodecs).

```bash
npm install
npm run dev
```

Abre http://localhost:5173.

### Atajos

| Tecla | Acción |
| --- | --- |
| Espacio / K / L | Reproducir-pausa / pausa / reproducir |
| J | Retroceder 5 s |
| ← / → | Fotograma anterior / siguiente (con Mayús: 1 s) |
| S | Dividir en el cabezal |
| Supr | Eliminar selección |
| Ctrl+D | Duplicar |
| Ctrl+Z / Ctrl+Y | Deshacer / rehacer |
| T | Añadir texto |
| + / − | Acercar / alejar la línea de tiempo |

## Publicar en GitHub

1. Crea un repositorio vacío en GitHub (por ejemplo `corte-y-queda`) y sube el proyecto:

   ```bash
   git remote add origin https://github.com/TU_USUARIO/corte-y-queda.git
   git push -u origin main
   ```

2. En el repositorio: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
   Cada push a `main` publica la web en `https://TU_USUARIO.github.io/corte-y-queda/`.
3. La web es una app instalable (PWA): en Chrome o Edge aparece el botón **⬇ Instalar app**
   (o el icono de instalar en la barra de direcciones). Una vez instalada funciona sin conexión.
4. Para publicar el instalador de Windows, crea una etiqueta de versión:

   ```bash
   git tag v0.1.0
   git push origin v0.1.0
   ```

   El workflow `release.yml` compila el `.msi` y el `.exe` en GitHub y los adjunta a una Release.

## Versión de escritorio (Tauri)

La app de escritorio usa el mismo editor dentro de WebView2. Para compilarla hace falta
[Rust](https://www.rust-lang.org/tools/install) y las herramientas de compilación de C++ de Visual Studio.

```bash
npm run tauri dev     # ventana de desarrollo
npm run tauri build   # instalador .msi / .exe en src-tauri/target/release/bundle
```

## Arquitectura

```
src/
  types.ts            modelo del proyecto (pistas, clips, recursos)
  store.ts            estado (zustand) con historial de deshacer/rehacer
  media.ts            dueño de los archivos: IndexedDB, URL de objeto, audio decodificado
  persistence.ts      autoguardado local
  engine/
    compositor.ts     dibuja un fotograma del proyecto en un canvas (vista previa y exportación)
    preview.ts        sincroniza un elemento <video>/<audio> por clip y enruta el audio por Web Audio
    audioMix.ts       mezcla sin conexión a 48 kHz (OfflineAudioContext)
    exporter.ts       fotogramas → VideoEncoder (H.264), mezcla → AudioEncoder (AAC), mp4-muxer
  ai/
    captions.ts       extrae el audio del clip a 16 kHz mono y crea los clips de texto
    captionsWorker.ts Whisper (transformers.js) en un Web Worker
  components/         interfaz (biblioteca, vista previa, línea de tiempo, inspector, exportación)
src-tauri/            contenedor de escritorio
```

## Limitaciones conocidas

- La exportación busca cada fotograma en el vídeo fuente: es fiable pero más lenta que un decodificador dedicado en proyectos largos.
- Los clips pueden superponerse en una pista; el que empieza después se dibuja encima.
- Whisper puede inventar texto en tramos sin voz (música, tonos). Revisa los subtítulos antes de exportar.
- La primera vez que generas subtítulos se descarga el modelo desde Hugging Face (40–250 MB); después queda en caché.
- No hay todavía archivo de proyecto portable para moverlo a otro equipo.
