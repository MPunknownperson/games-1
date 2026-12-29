const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('@playwright/test');

(async () => {
  const browser = await chromium.launch({ headless: true,
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(60000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    await page.goto(process.env.BASE_URL || 'http://127.0.0.1:5173/', { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: /^Begin/ }).click();
    await page.waitForFunction(() => window.__renderer?.isReady());
    await page.keyboard.press('x');
    await page.locator('.world-fallback.is-hidden').waitFor();

    const fixture = await page.evaluate(() => {
      const w = window.__world, r = window.__renderer, p = w.player;
      const foe = w.actors.find((a) => a.kind === 'foe' && a.foeKind === 'brute');
      p.x = 65; p.z = 65; p.y = 0; p.vx = p.vy = p.vz = 0; p.facing = 0;
      p.hp = p.maxHp = 1000;
      foe.x = 65.9; foe.z = 67.4; foe.y = 0; foe.vx = foe.vy = foe.vz = 0;
      foe.hp = foe.maxHp = 1000; foe.facing = Math.PI;
      foe.intent = 'chase'; foe.targetId = p.id; foe.actionTargetId = p.id;
      foe.action = 'windup'; foe.actionT = 0; foe.actionDur = 100; foe.attackCooldown = 100;
      p.action = 'attack1'; p.actionT = 0.2; p.actionDur = 100; p.actionHit = true; p.actionTargetId = foe.id;
      r.yaw = Math.PI + 0.25; r.distance = 4.3;
      return { player: p.id, foe: foe.id };
    });
    await page.waitForFunction(({ player, foe }) => {
      const r = window.__renderer;
      return r.visuals.get(player)?.rig?.targeting.aimWeight > 0.6
        && r.visuals.get(foe)?.rig?.targeting.lookWeight > 0.7;
    }, fixture);
    const bound = await page.evaluate(({ player, foe }) => {
      const w = window.__world, r = window.__renderer;
      return {
        playerTarget: w.animationIntent(w.player).targetId,
        foeTarget: w.animationIntent(w.byId(foe)).targetId,
        springs: r.visuals.get(player).rig.springs.length,
        native: r.visuals.get(player).rig.ozzMatricesActive,
        finite: [...r.visuals.values()].filter((v) => v.rig).every((v) =>
          v.rig.skeleton.bones.every((bone) => bone.quaternion.toArray().every(Number.isFinite))),
      };
    }, fixture);
    assert.equal(bound.playerTarget, fixture.foe);
    assert.equal(bound.foeTarget, fixture.player);
    assert.ok(bound.springs >= 5 && bound.native && bound.finite);
    fs.mkdirSync('test-results', { recursive: true });
    await page.screenshot({ path: 'test-results/procedural-targeting.png' });

    const shot = await page.evaluate(({ player, foe }) => {
      const w = window.__world, r = window.__renderer, p = w.player;
      p.action = undefined; p.focus = 100; p.spells = ['bolt'];
      if (!w.castBolt(p, w.byId(foe))) throw new Error('Fixture spell could not be cast');
      w.elapsed += 0.03; r.render(0.03);
      const v = r.visuals.get(player), Vector = r.camera.position.constructor;
      const attributes = v.shot.geometry.attributes.position;
      const start = v.obj.localToWorld(new Vector().fromBufferAttribute(attributes, 0));
      const end = v.obj.localToWorld(new Vector().fromBufferAttribute(attributes, 1));
      const tip = v.rig.weapon.tip.getWorldPosition(new Vector());
      return { startError: start.distanceTo(tip), endError: end.distanceTo(new Vector(p.shotX, p.shotY, p.shotZ)), target: p.shotTargetId };
    }, fixture);
    assert.ok(shot.startError < 0.001 && shot.endError < 0.001, JSON.stringify(shot));
    assert.equal(shot.target, fixture.foe);

    await page.keyboard.press('Escape');
    await page.locator('.animation-status', { hasText: 'always active' }).waitFor();
    assert.equal(await page.getByRole('button', { name: /Look-at IK:|Weapon IK:|Secondary motion:/ }).count(), 0);
    await page.screenshot({ path: 'test-results/animation-status.png' });
    await page.getByRole('button', { name: 'Resume', exact: true }).click();
    await page.evaluate(() => {
      const p = window.__world.player;
      p.action = undefined; p.actionTargetId = undefined;
      window.__motionStart = { x: p.x, z: p.z };
    });
    await page.keyboard.down('w');
    await page.waitForFunction(({ player }) => window.__renderer.visuals.get(player).motion.speed > 1, fixture);
    const moving = await page.evaluate(({ player }) => {
      const w = window.__world, v = window.__renderer.visuals.get(player);
      return { speed: v.motion.speed, phase: v.phase, facingError: Math.abs(v.obj.rotation.y - w.player.facing),
        distance: Math.hypot(w.player.x - window.__motionStart.x, w.player.z - window.__motionStart.z) };
    }, fixture);
    await page.waitForTimeout(500);
    await page.keyboard.up('w');
    assert.ok(moving.distance > 0.01 && moving.phase > 0 && moving.speed > 1 && moving.facingError < 1e-8);
    assert.deepEqual(errors, []);
    console.log('Procedural animation browser checks passed: AI binding, weapon sockets, always-on layers, native skinning, and locomotion.');
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });