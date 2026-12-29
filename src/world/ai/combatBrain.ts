import { CompositeGoal, GameEntity, Goal, GoalEvaluator, State, StateMachine, Think } from 'yuka';
import type { Actor, Point } from '../simulation';
import type { Awareness } from './perception';
import type { AttackName } from '../choreography';

export interface CombatSituation {
  now: number; actor: Actor; target?: Actor; awareness?: Awareness;
  distance: number; reach: number; canEngage: boolean;
}
export interface CombatCommand {
  move: 'hold' | 'pursuit' | 'offset' | 'backstep' | 'search';
  point?: Point; attack?: AttackName; block?: boolean;
}
type PlanName = 'assault' | 'berserk' | 'guard-counter' | 'backstep';
type Step = { kind: 'approach' | 'attack' | 'guard' | 'backstep' | 'recover'; duration?: number; clip?: AttackName };

class CombatAgent extends GameEntity {
  context!: CombatSituation;
  command: CombatCommand = { move: 'hold' };
  mode = 'idle';
  plan: PlanName = 'assault';
  step = 'waiting';
  nextReview = 0;
  readonly think = new Think<CombatAgent>(this);
  readonly outer = new StateMachine<CombatAgent>(this);
  readonly tactical = new StateMachine<CombatAgent>(this);
  readonly cooldowns: { combo: number; guard: number; backstep: number };

  constructor(actor: Actor) {
    super();
    this.cooldowns = actor.brainCooldowns ?? { combo: 0, guard: 0, backstep: 0 };
    actor.brainCooldowns = this.cooldowns;
    for (const mode of ['idle', 'search', 'combat', 'dead']) this.outer.add(mode, new AwarenessState(mode));
    for (const plan of ['assault', 'berserk', 'guard-counter', 'backstep'] as const) this.tactical.add(plan, new TacticState(plan));
    this.think.addEvaluator(new CombatEvaluator('assault'));
    this.think.addEvaluator(new CombatEvaluator('berserk'));
    this.think.addEvaluator(new CombatEvaluator('guard-counter'));
    this.think.addEvaluator(new CombatEvaluator('backstep'));
    this.tactical.changeTo('assault'); this.outer.changeTo('idle');
  }
}

class AwarenessState extends State<CombatAgent> {
  constructor(private name: string) { super(); }
  enter(owner: CombatAgent) {
    owner.mode = this.name;
    owner.think.clearSubgoals(); owner.think.status = Goal.STATUS.INACTIVE;
  }
  execute(owner: CombatAgent) {
    if (this.name === 'combat') owner.tactical.update();
    else if (this.name === 'search' && owner.context.awareness) {
      const { awareness, actor, now } = owner.context;
      const at = awareness.lastKnown;
      const arrived = Math.hypot(actor.x - at.x, actor.z - at.z) < 1;
      const angle = Math.floor(Math.max(0, now - awareness.lastSeenAt - 1) / 1.4) * 2.4;
      owner.command = { move: 'search', point: arrived
        ? { x: at.x + Math.sin(angle) * 1.4, z: at.z + Math.cos(angle) * 1.4 } : { x: at.x, z: at.z } };
      owner.step = arrived ? 'investigate last sighting' : 'reach last sighting';
    } else owner.step = this.name === 'dead' ? 'inactive' : 'patrol';
  }
}

class TacticState extends State<CombatAgent> {
  constructor(private name: PlanName) { super(); }
  enter(owner: CombatAgent) { owner.plan = this.name; }
  execute(owner: CombatAgent) { owner.think.execute(); }
}

class ActionGoal extends Goal<CombatAgent> {
  private until = 0;
  private started = false;
  constructor(owner: CombatAgent, readonly action: Step) { super(owner); }
  activate() { this.until = this.owner!.context.now + (this.action.duration ?? 0); this.status = Goal.STATUS.ACTIVE; }
  execute() {
    const owner = this.owner!, c = owner.context, a = c.actor;
    owner.step = this.action.kind === 'attack' ? this.action.clip ?? 'attack1' : this.action.kind;
    if (!c.awareness?.visible || !c.target?.alive) { this.status = Goal.STATUS.FAILED; return; }
    switch (this.action.kind) {
      case 'approach':
        if (c.distance <= c.reach && c.canEngage) this.status = Goal.STATUS.COMPLETED;
        else owner.command = { move: c.canEngage ? 'pursuit' : 'offset' };
        break;
      case 'attack':
        if (c.distance > c.reach + 0.6 || !c.canEngage) { this.status = Goal.STATUS.FAILED; break; }
        if (!this.started && !a.action && (a.attackCooldown ?? 0) <= 0) {
          owner.command.attack = this.action.clip ?? 'attack1'; this.started = true; this.until = c.now + 0.05;
        } else if (this.started && !a.action && c.now > this.until) this.status = Goal.STATUS.COMPLETED;
        break;
      case 'guard':
        owner.command.block = true;
        if (c.now >= this.until) { owner.command.block = false; this.status = Goal.STATUS.COMPLETED; }
        break;
      case 'backstep': {
        const dx = a.x - c.target.x, dz = a.z - c.target.z, d = Math.hypot(dx, dz) || 1;
        owner.command = { move: 'backstep', point: { x: a.x + dx / d * 2.5, z: a.z + dz / d * 2.5 } };
        if (c.now >= this.until || c.distance > c.reach + 2) this.status = Goal.STATUS.COMPLETED;
        break;
      }
      case 'recover': if (c.now >= this.until && !a.action) this.status = Goal.STATUS.COMPLETED; break;
    }
  }
}

class CombatPlan extends CompositeGoal<CombatAgent> {
  constructor(owner: CombatAgent, readonly name: PlanName, private steps: Step[]) { super(owner); }
  activate() {
    this.clearSubgoals();
    for (const step of this.steps) this.addSubgoal(new ActionGoal(this.owner!, step));
    this.status = Goal.STATUS.ACTIVE;
  }
  execute() { this.status = this.executeSubgoals(); }
  terminate() { this.clearSubgoals(); }
}

class CombatEvaluator extends GoalEvaluator<CombatAgent> {
  constructor(private name: PlanName) { super(1); }
  calculateDesirability(owner: CombatAgent) {
    const c = owner.context, a = c.actor, health = a.hp / Math.max(1, a.maxHp);
    if (!c.awareness?.visible || !c.target?.alive) return 0;
    const close = c.distance < c.reach + 0.8;
    const boss = a.boss || a.foeKind === 'brute';
    const humanoid = boss || a.foeKind === 'stalker';
    const incoming = !!c.target.action && (c.target.action.startsWith('attack') || c.target.action === 'windup');
    switch (this.name) {
      case 'backstep': return humanoid && health < 0.25 && c.distance < c.reach * 0.8 && c.now >= owner.cooldowns.backstep ? 1 : 0;
      case 'guard-counter': return humanoid && incoming && close && c.now >= owner.cooldowns.guard ? 0.96 : 0;
      case 'berserk': return boss && health < 0.48 && c.distance < c.reach + 3 && c.canEngage && c.now >= owner.cooldowns.combo ? 0.91 : 0;
      default: return 0.4;
    }
  }
  setGoal(owner: CombatAgent) {
    const current = owner.think.currentSubgoal();
    if (current instanceof CombatPlan && current.name === this.name && current.active()) return;
    const now = owner.context.now;
    let steps: Step[];
    if (this.name === 'berserk') {
      owner.cooldowns.combo = now + 5;
      steps = [{ kind: 'approach' }, { kind: 'attack', clip: 'attack1' }, { kind: 'recover', duration: 0.1 },
        { kind: 'attack', clip: 'attack2' }, { kind: 'recover', duration: 0.1 }, { kind: 'attack', clip: 'attack3' }, { kind: 'recover', duration: 0.8 }];
    } else if (this.name === 'guard-counter') {
      owner.cooldowns.guard = now + 2.2;
      steps = [{ kind: 'guard', duration: 0.55 }, { kind: 'approach' }, { kind: 'attack', clip: 'attack2' }, { kind: 'recover', duration: 0.4 }];
    } else if (this.name === 'backstep') {
      owner.cooldowns.backstep = now + 3;
      steps = [{ kind: 'backstep', duration: 0.6 }, { kind: 'guard', duration: 0.35 }, { kind: 'approach' }, { kind: 'attack', clip: 'attack1' }];
    } else steps = [{ kind: 'approach' }, { kind: 'attack', clip: 'attack1' }, { kind: 'recover', duration: 0.7 }];
    owner.think.clearSubgoals(); owner.think.addSubgoal(new CombatPlan(owner, this.name, steps));
    owner.tactical.changeTo(this.name);
  }
}

/** Awareness is the parent FSM; tactical states execute utility-selected composite plans. */
export class CombatBrain {
  private agents = new Map<string, CombatAgent>();
  update(context: CombatSituation): CombatCommand {
    let agent = this.agents.get(context.actor.id);
    if (!agent) { agent = new CombatAgent(context.actor); this.agents.set(context.actor.id, agent); }
    agent.context = context; agent.command = { move: 'hold' };
    const mode = context.actor.hp <= 0 ? 'dead' : context.awareness?.visible ? 'combat' : context.awareness ? 'search' : 'idle';
    if (agent.mode !== mode) agent.outer.changeTo(mode);
    if (mode === 'combat' && context.now >= agent.nextReview && !context.actor.action) {
      agent.nextReview = context.now + 0.35;
      // Do not replace an in-flight combo each time another goal's score changes.
      if (agent.think.active() && (agent.plan === 'assault' || !agent.think.currentSubgoal()?.active())) agent.think.arbitrate();
    }
    agent.outer.update();
    context.actor.aiState = { mode, plan: mode === 'combat' ? agent.plan : mode, step: agent.step };
    return agent.command;
  }
  prune(actors: Actor[]) {
    const living = new Set(actors.filter((a) => a.alive).map((a) => a.id));
    for (const [id, agent] of this.agents) if (!living.has(id)) { agent.think.terminate(); this.agents.delete(id); }
  }
}