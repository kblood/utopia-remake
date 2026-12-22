// The module mixer on the audio thread: an AudioWorkletProcessor around the same ModPlayer the tests render. Loaded by
// webaudio.ts with `audioWorklet.addModule`; the main thread only sends commands and gets clock ticks and filter changes back.

import { CHANNELS, ModPlayer, type EffectTail, type ModSong } from "./modplayer.js";

export type WorkletCommand =
  /** Build a player for `song`, at its start. */
  | { type: "load"; id: number; song: ModSong; muted: boolean[] }
  /** Render the loaded player, or silence. The player keeps its position while it does not run. */
  | { type: "run"; running: boolean }
  | { type: "mute"; channel: number; muted: boolean; tail?: EffectTail | null }
  /** `ModPlayer.scheduleHandBack` at an AudioContext time. */
  | { type: "handBack"; channel: number; time: number; tail: EffectTail }
  | { type: "adopt"; channel: number; tail: EffectTail }
  | { type: "effectRegisters"; channel: number; data: Int8Array }
  | { type: "dmaOff" }
  | { type: "close" };

export type WorkletEvent =
  /** Audio clock, every TICK_FRAMES frames, also while nothing plays. */
  | { type: "tick"; time: number }
  /** Effect E0x of player `id`. */
  | { type: "filter"; id: number; enabled: boolean };

// AudioWorkletGlobalScope, which TypeScript's DOM library does not declare
declare const sampleRate: number;
declare const currentTime: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

/** About 11 ms: finer than the 20 ms frame in which sound effects take and return a module voice. */
const TICK_FRAMES = 512;

class ModPlayerProcessor extends AudioWorkletProcessor {
  private player: ModPlayer | null = null;
  private running = false;
  private open = true;
  private sinceTick = TICK_FRAMES;

  constructor() {
    super();
    this.port.onmessage = (event: MessageEvent<WorkletCommand>) => this.command(event.data);
  }

  private command(c: WorkletCommand): void {
    if (c.type === "load") {
      const id = c.id;
      // the switchable filter sits behind this node, in the bus that music and effects share
      const onPaulaFilterChange = (enabled: boolean): void => this.send({ type: "filter", id, enabled });
      this.player = new ModPlayer(c.song, { sampleRate, paulaFilter: "none", onPaulaFilterChange });
      for (let ch = 0; ch < CHANNELS; ch++) this.player.setChannelMuted(ch, c.muted[ch]);
    } else if (c.type === "run") this.running = c.running;
    else if (c.type === "mute") this.player?.setChannelMuted(c.channel, c.muted, c.tail);
    else if (c.type === "handBack") this.player?.scheduleHandBack(c.channel, (c.time - currentTime) * sampleRate, c.tail);
    else if (c.type === "adopt") this.player?.adoptEffect(c.channel, c.tail);
    else if (c.type === "effectRegisters") this.player?.loadEffectRegisters(c.channel, c.data);
    else if (c.type === "dmaOff") this.player?.dmaOff();
    else this.open = false;
  }

  private send(event: WorkletEvent): void {
    this.port.postMessage(event);
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const [left, right] = outputs[0];
    if (this.running && this.player) this.player.render(left, right);
    this.sinceTick += left.length;
    if (this.sinceTick >= TICK_FRAMES) {
      this.sinceTick = 0;
      this.send({ type: "tick", time: currentTime });
    }
    return this.open;
  }
}

registerProcessor("utopia-mod-player", ModPlayerProcessor);
