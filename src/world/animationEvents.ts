export interface AnimationEvent {
  actorId: string;
  actionId: number;
  clip: string;
  name: string;
  keyframeId: string;
  time: number;
}

/** Dispatch belongs to the simulation, so editor scrubbing and render cadence cannot deal damage. */
export class AnimationEventHub {
  readonly recent: AnimationEvent[] = [];
  private listeners = new Map<string, Set<(event: AnimationEvent) => void>>();
  on(name: string, handler: (event: AnimationEvent) => void) {
    let listeners = this.listeners.get(name);
    if (!listeners) { listeners = new Set(); this.listeners.set(name, listeners); }
    listeners.add(handler);
    return () => { listeners.delete(handler); if (!listeners.size) this.listeners.delete(name); };
  }
  emit(event: AnimationEvent) {
    this.recent.push(event); if (this.recent.length > 32) this.recent.shift();
    for (const listener of this.listeners.get(event.name) ?? []) listener(event);
    for (const listener of this.listeners.get('*') ?? []) listener(event);
  }
}