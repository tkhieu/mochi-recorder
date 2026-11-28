const path = require("path");
const { PassThrough } = require("stream");
const BaseCapture = require("./base-capture");
const { FFmpegStartupError } = require("../utils/ffmpeg-manager");

// MediaRecorder bitrate per quality preset. FFmpeg re-encodes the stream
// with the preset CRF afterwards, so this only has to be high enough not
// to lose detail before that.
const BITRATE_MAP = {
  low: 8_000_000,
  medium: 16_000_000,
  high: 30_000_000,
};

const RECORDER_EVENT_TIMEOUT_MS = 15000;
const RECORDER_STOP_TIMEOUT_MS = 5000;

/**
 * Wayland capture through the xdg-desktop-portal ScreenCast interface
 * (GNOME, KDE and every compositor without wlr-screencopy).
 *
 * Chromium talks to the portal and PipeWire: desktopCapturer.getSources
 * shows the system screen-sharing dialog, a hidden window records the
 * chosen screen with MediaRecorder, and the WebM chunks are streamed into
 * the regular FFmpeg pipeline through its stdin. Audio mixing and the
 * final encode stay in base-capture.
 *
 * The portal always delivers the whole screen in physical pixels, so the
 * selected region is cropped by FFmpeg relative to the shared screen and
 * scaled back to the region size in logical pixels, which is the
 * coordinate space of the cursor metadata.
 */
class PortalCapture extends BaseCapture {
  constructor() {
    super();
    // Region is cropped by buildVideoFilter, not by the base crop filter
    this.handlesRegionNatively = true;
    this.recorderWindow = null;
    this.chunkStream = null;
    this.displayBounds = null;
    this.streamInfo = null;
  }

  /**
   * FFmpeg filter that crops `region` out of a capture of the screen with
   * `displayBounds`, expressed as fractions of the input size so it holds
   * for any HiDPI scale, then scales it to the region size.
   * Both rectangles use global logical coordinates.
   */
  static buildRegionFilter(region, displayBounds) {
    const clamp01 = (v) => Math.min(1, Math.max(0, v));
    const fmt = (v) => Number(v.toFixed(6));

    const left = clamp01((region.x - displayBounds.x) / displayBounds.width);
    const top = clamp01((region.y - displayBounds.y) / displayBounds.height);
    const right = clamp01(
      (region.x + region.width - displayBounds.x) / displayBounds.width
    );
    const bottom = clamp01(
      (region.y + region.height - displayBounds.y) / displayBounds.height
    );

    if (right - left <= 0 || bottom - top <= 0) {
      throw new FFmpegStartupError(
        "Capture area is outside screen bounds",
        `region=${JSON.stringify(region)} display=${JSON.stringify(displayBounds)}`
      );
    }

    // Output size in logical pixels, even for x264
    // Round first: fractions like 704/1080*1080 land just below the integer
    const even = (v) => Math.max(2, Math.floor(Math.round(v) / 2) * 2);
    const outWidth = even((right - left) * displayBounds.width);
    const outHeight = even((bottom - top) * displayBounds.height);

    const w = fmt(right - left);
    const h = fmt(bottom - top);
    return (
      `crop=w=trunc(iw*${w}/2)*2:h=trunc(ih*${h}/2)*2` +
      `:x=trunc(iw*${fmt(left)}):y=trunc(ih*${fmt(top)})` +
      `,scale=${outWidth}:${outHeight}`
    );
  }

  /**
   * Display holding the center of the region; the user is expected to
   * share that screen in the portal dialog.
   */
  findDisplayForRegion(region) {
    const { screen } = require("electron");
    if (!region || region.width <= 0 || region.height <= 0) {
      return screen.getPrimaryDisplay();
    }
    return screen.getDisplayNearestPoint({
      x: Math.round(region.x + region.width / 2),
      y: Math.round(region.y + region.height / 2),
    });
  }

  buildVideoFilter(videoInputIndex) {
    if (!this.region || this.region.width <= 0 || this.region.height <= 0) {
      return null;
    }
    const filter = PortalCapture.buildRegionFilter(
      this.region,
      this.displayBounds
    );
    return `[${videoInputIndex}:v]${filter}[vout]`;
  }

  async buildVideoArgs() {
    // Video comes from the hidden recorder window through ffmpeg's stdin
    return [
      "-thread_queue_size",
      "4096",
      "-f",
      "webm",
      "-i",
      "-",
      "-r",
      String(this.fps),
    ];
  }

  async pickScreenSource() {
    const { desktopCapturer } = require("electron");
    // On Wayland this opens the portal dialog and resolves with the single
    // screen the user picked, or with no source when the dialog is cancelled
    const sources = await desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: { width: 0, height: 0 },
    });
    if (!sources || sources.length === 0) {
      throw new FFmpegStartupError("Screen sharing was cancelled");
    }
    return sources[0];
  }

  waitForRecorderEvent(eventName, timeoutMs) {
    const ipc = this.recorderWindow.webContents.ipc;
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        ipc.removeListener(eventName, onEvent);
        ipc.removeListener("portal-capture:error", onError);
      };
      const onEvent = (_event, payload) => {
        cleanup();
        resolve(payload);
      };
      const onError = (_event, message) => {
        cleanup();
        reject(new FFmpegStartupError(`Screen capture failed: ${message}`));
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(
          new FFmpegStartupError(
            `Screen capture did not respond (${eventName})`
          )
        );
      }, timeoutMs);
      ipc.on(eventName, onEvent);
      ipc.once("portal-capture:error", onError);
    });
  }

  async startRecorderWindow(sourceId) {
    const { BrowserWindow } = require("electron");
    this.recorderWindow = new BrowserWindow({
      show: false,
      webPreferences: {
        nodeIntegration: true,
        contextIsolation: false,
        // Keep MediaRecorder running at full rate while the window is hidden
        backgroundThrottling: false,
      },
    });

    const ipc = this.recorderWindow.webContents.ipc;
    ipc.on("portal-capture:chunk", (_event, chunk) => {
      if (this.chunkStream && !this.chunkStream.writableEnded) {
        this.chunkStream.write(Buffer.from(chunk));
      }
    });
    ipc.on("portal-capture:ended", () => {
      // The user stopped sharing from the system indicator: end the video
      // input; the recording is finalized on the next stop
      console.warn("[PortalCapture] Screen sharing ended by the system");
      this.endChunkStream();
    });

    await this.recorderWindow.loadFile(
      path.join(__dirname, "../../renderer/portal-capture.html")
    );

    const started = this.waitForRecorderEvent(
      "portal-capture:started",
      RECORDER_EVENT_TIMEOUT_MS
    );
    this.recorderWindow.webContents.send("portal-capture:start", {
      sourceId,
      fps: this.fps,
      bitrate: BITRATE_MAP[this.quality] || BITRATE_MAP.medium,
    });
    this.streamInfo = await started;
    console.log(
      "[PortalCapture] Recording stream:",
      JSON.stringify(this.streamInfo)
    );

    this.warnOnScreenMismatch();
  }

  warnOnScreenMismatch() {
    const settings = this.streamInfo && this.streamInfo.settings;
    if (!settings || !settings.width || !settings.height) return;
    const streamRatio = settings.width / settings.height;
    const displayRatio = this.displayBounds.width / this.displayBounds.height;
    if (Math.abs(streamRatio - displayRatio) > 0.02) {
      console.warn(
        `[PortalCapture] Shared screen is ${settings.width}x${settings.height}, ` +
          `but the selected area is on a ${this.displayBounds.width}x${this.displayBounds.height} display; ` +
          "the recorded area may be wrong if another screen was shared"
      );
    }
  }

  endChunkStream() {
    if (this.chunkStream && !this.chunkStream.writableEnded) {
      this.chunkStream.end();
    }
  }

  closeRecorderWindow() {
    if (this.recorderWindow && !this.recorderWindow.isDestroyed()) {
      this.recorderWindow.destroy();
    }
    this.recorderWindow = null;
  }

  cleanup() {
    this.endChunkStream();
    this.closeRecorderWindow();
    this.chunkStream = null;
    this.videoInputStream = null;
  }

  async startRecording(outputPath) {
    this.displayBounds = this.findDisplayForRegion(this.region).bounds;
    this.streamInfo = null;

    try {
      const source = await this.pickScreenSource();
      this.chunkStream = new PassThrough();
      this.videoInputStream = this.chunkStream;
      await this.startRecorderWindow(source.id);
      await super.startRecording(outputPath);
    } catch (err) {
      this.cleanup();
      throw err;
    }
  }

  async stopRecording() {
    if (this.recorderWindow && !this.recorderWindow.isDestroyed()) {
      const stopped = this.waitForRecorderEvent(
        "portal-capture:stopped",
        RECORDER_STOP_TIMEOUT_MS
      ).catch((err) => {
        console.warn(`[PortalCapture] ${err.message}`);
      });
      this.recorderWindow.webContents.send("portal-capture:stop");
      // Wait for the last chunk so the WebM input ends cleanly
      await stopped;
    }
    this.cleanup();
    return super.stopRecording();
  }
}

module.exports = PortalCapture;
