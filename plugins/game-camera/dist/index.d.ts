import type { PluginListenerHandle } from '@capacitor/core';

export interface RecordingEvent {
  /**
   * finishing: the live recording is being turned into one playable MP4 (can take a minute).
   * notSaved: a stream with saveCopy off ended, so there's no video.
   */
  state: 'started' | 'finishing' | 'stopped' | 'notSaved' | 'error';
  /** Filming phone's clock when recording began (ms since epoch). */
  startedAt?: number;
  /** Absolute file path of the video (stopped), for saving to the gallery. */
  path?: string;
  /** file:// URL (stopped), for Capacitor.convertFileSrc and Share. */
  uri?: string;
  durationMs?: number;
  message?: string;
  /** Left behind when the app closed mid-recording, found by recoverRecordings(). */
  recovered?: boolean;
  /** Already on the phone where people can find it (iOS Files, Android gallery). */
  saved?: boolean;
  /** A piece that couldn't be joined to the main video, which follows as its own 'stopped'. */
  extra?: boolean;
  /** iOS live: where each piece of the video was in the match. More than one if writing was interrupted. */
  pieces?: { atMs: number; durationMs: number }[];
}

export interface DeviceStatus {
  /** 0–1, or -1 if unknown. */
  battery: number;
  charging: boolean;
  /** Free storage in bytes, or -1 if unknown. */
  freeBytes: number;
  thermal: 'nominal' | 'fair' | 'serious' | 'critical';
  /** What the phone is using for internet right now. */
  network?: 'wifi' | 'cellular' | 'other' | 'none' | 'unknown';
}

/** Sent about once a second while live: the same reading as the badge on the camera screen. */
export interface HealthEvent {
  /** Bits per second actually going out. */
  sentBps: number;
  level: 'good' | 'fair' | 'poor';
  hot: boolean;
}

export interface LiveEvent {
  state: 'connecting' | 'live' | 'reconnecting' | 'failed' | 'ended';
  message?: string;
}

export interface GameCameraPlugin {
  /**
   * Shows the full-screen camera over the app (asks for camera + microphone access).
   * With `stream`, the red button goes live (RTMP/RTMPS + stream key) and keeps a copy on the
   * phone (unless `saveCopy` is false), written as it streams; the scoreboard and the Loggerhead tag are drawn into the video. `quality` sets the
   * stream's size and top bitrate (high 720p 2.5 Mbps, medium 720p 1.5 Mbps, low 480p 0.8 Mbps);
   * the bitrate then follows the connection. The camera shows the stream's health while live.
   * Pinching the screen zooms the camera (up to 8×), live or not; the zoom is in the stream and
   * the copy. A badge shows the zoom while it isn't 1×; tapping it goes back to 1×.
   */
  open(options?: { stream?: { url: string; key: string; quality?: 'high' | 'medium' | 'low'; saveCopy?: boolean } }): Promise<void>;
  /** Battery, free space and heat, for the checks before filming. */
  deviceStatus(): Promise<DeviceStatus>;
  /** Videos left behind when the app closed mid-recording, ready to save (camera must be closed). */
  recoverRecordings(): Promise<{ recordings: RecordingEvent[] }>;
  /** Deletes a finished game video (only ones this camera made), from the path and uri it was reported with. */
  deleteRecording(options: { path: string; uri: string }): Promise<void>;
  /** Stops any recording and removes the camera. Emits 'closed'. */
  close(): Promise<void>;
  /** Scoreboard text on the camera screen, e.g. title "Lakers 18 – 16 Waves", subtitle "Set 2". */
  setScoreboard(options: {
    title?: string; subtitle?: string; status?: string; connected?: boolean;
    /** Live stream bar: team names, points, "Set 2 · Sets 1–0", who serves ("home" | "away" | ""), "Serving: #12 Ava". */
    home?: string; away?: string; homeScore?: string; awayScore?: string; info?: string; serving?: string; server?: string;
  }): Promise<void>;
  /** Banner under the scoreboard for a few seconds, e.g. "KILL · #12 Ava". */
  showPlay(options: { text: string }): Promise<void>;
  /** Where the recording is right now (for rally markers). */
  mark(): Promise<{ recording: boolean; positionMs: number }>;
  addListener(eventName: 'recording', listener: (e: RecordingEvent) => void): Promise<PluginListenerHandle>;
  addListener(eventName: 'live', listener: (e: LiveEvent) => void): Promise<PluginListenerHandle>;
  addListener(eventName: 'health', listener: (e: HealthEvent) => void): Promise<PluginListenerHandle>;
  addListener(eventName: 'closed', listener: () => void): Promise<PluginListenerHandle>;
}

export declare const GameCamera: GameCameraPlugin;
