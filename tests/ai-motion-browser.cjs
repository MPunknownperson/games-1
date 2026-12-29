const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('@playwright/test');

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
    page.setDefaultTimeout(60000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    await page.goto('http://127.0.0.1:5173/', { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: /^Begin/ }).click();
    await page.waitForFunction(() => window.__renderer?.isReady());
    await page.keyboard.press('x');
    await page.locator('.world-fallback.is-hidden').waitFor();
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.world-fallback')).opacity === '0');
    await page.keyboard.press('Escape');
    await page.locator('.animation-status', { hasText: 'always active' }).waitFor();
    assert.equal(await page.getByRole('button', { name: /Look-at IK:|Weapon IK:|Secondary motion:/ }).count(), 0);
    const hideMenu = await page.addStyleTag({ content: '.menu { visibility: hidden !important; }' });
    await page.evaluate(() => {
      const w = window.__world, r = window.__renderer, p = w.player;
      p.x = 65; p.z = 65; p.y = 0; p.vy = 0; p.vx = 0; p.vz = 2; p.facing = 0;
      p.action = undefined; p.actionTargetId = undefined; p.lookAt = undefined;
      w.dialogue = null;
      window.__renderFrame = r.render.bind(r); r.render = () => {};
      window.__renderFrame(0.02);
    });
    fs.mkdirSync('test-results', { recursive: true });
    for (const [name, phase] of [['contact', 0.18], ['toe-off', 0.58], ['swing', 0.78]]) {
      const pose = await page.evaluate((wanted) => {
        const w = window.__world, r = window.__renderer, p = w.player;
        const v = r.visuals.get(p.id), Vector = r.camera.position.constructor;
        for (let i = 0; i < 90; i++) {
          w.elapsed += 1 / 60; p.z += 2 / 60;
          window.__renderFrame(1 / 60);
          const phase = v.phase / (Math.PI * 2);
          if (Math.abs(phase - wanted) < 0.025) break;
        }
        r.camera.position.set(p.x + 3.2, 1.4, p.z + 0.8);
        r.camera.lookAt(p.x, 0.95, p.z); r.camera.updateMatrixWorld(true);
        r.renderer.render(r.scene, r.camera);
        return { phase: v.phase / (Math.PI * 2), planted: v.rig.feet[0].planted, weight: v.rig.feet[0].weight,
          height: v.rig.bones.lFoot.getWorldPosition(new Vector()).y,
          finite: v.rig.skeleton.bones.every((bone) => bone.matrixWorld.elements.every(Number.isFinite)) };
      }, phase);
      assert.ok(pose.finite, `${name} produced invalid matrices`);
      if (name === 'contact') assert.ok(pose.planted && pose.weight > 0.7 && pose.height < 0.11, JSON.stringify(pose));
      if (name === 'swing') assert.ok(!pose.planted && pose.weight === 0 && pose.height > 0.16, JSON.stringify(pose));
      await page.screenshot({ path: `test-results/gait-${name}.png` });
    }
    await hideMenu.evaluate((element) => element.remove());
    await page.evaluate(() => { window.__renderer.render = window.__renderFrame; });
    await page.getByRole('button', { name: 'Resume', exact: true }).click();
    assert.ok(await page.evaluate(() => window.__world.aiInfo.agents > 10));
    assert.deepEqual(errors, []);
    await page.close();

    const editor = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const editorErrors = [];
    editor.on('pageerror', (error) => editorErrors.push(error.message));
    await editor.route('https://updates.theatrejs.com/**', (route) => route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } }));
    await editor.goto('http://127.0.0.1:5173/?theatre=1', { waitUntil: 'networkidle' });
    await editor.locator('#theatrejs-studio-root').waitFor();
    const edit = await editor.evaluate(async () => {
      const api = await import('/src/world/choreography.ts');
      await api.initializeChoreography();
      const resources = performance.getEntriesByType('resource').map((entry) => entry.name);
      const core = (await import(resources.find((name) => name.includes('/@theatre_core.js?')))).default;
      const studio = (await import(resources.find((name) => name.includes('/@theatre_studio.js?')))).default.default;
      const state = await (await fetch('/src/world/choreography.json')).json();
      const project = core.getProject('Preserve Choreography', { state });
      const attack = project.sheet('Attack One');
      const events = attack.object('Events', { event: core.types.string('') });
      attack.sequence.position = 0.12;
      studio.transaction(({ set }) => set(events.props.event, 'custom-cue'));
      const markers = api.attackEventsBetween('attack1', 0, 0.15);
      const defaults = (await import('/src/world/authoredGait.ts')).authoredGait(0);
      const walk = project.sheet('Locomotion'), gait = walk.object('Gait', { ...defaults }, { reconfigure: true });
      walk.sequence.position = 0.8;
      studio.transaction(({ set }) => set(gait.props.leftLift, 0.22));
      const changed = api.sampleLocomotion(0.8 * Math.PI * 2).leftLift;
      const { buildRig, animateRig, disposeRig } = await import('/src/world/rig.ts');
      const rig = buildRig({ coat: '#52604a', trim: '#b8a171', skin: '#c99470', pants: '#38342f', hair: '#30251f' });
      for (let i = 0; i < 30; i++) animateRig(rig, 'walk', i / 60, 1 / 60,
        { phase: 0.8 * Math.PI * 2, speed: 2, actionT: 0, grounded: true, groundHeight: () => 0 });
      const footY = rig.bones.lFoot.matrixWorld.elements[13];
      disposeRig(rig); rig.mesh.geometry.dispose();
      const exported = await api.exportChoreographyState();
      return { markers, changed, footY, json: JSON.stringify(exported) };
    });
    assert.ok(edit.markers.some((marker) => marker.name === 'custom-cue'), 'a live custom keyframe was not bound to event traversal');
    assert.ok(Math.abs(edit.changed - 0.22) < 1e-6 && edit.footY > 0.26, `live gait curve did not update the skeleton: ${JSON.stringify({ changed: edit.changed, footY: edit.footY })}`);
    assert.ok(edit.json.includes('custom-cue') && edit.json.includes('Locomotion'));
    assert.deepEqual(editorErrors, []);
    await editor.close();
    console.log('Natural gait frames, automatic procedural layers, Yuka runtime, live Theatre curve editing, custom keyframe events, and JSON export passed.');
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });