export function mountHeroFarm() {
  const host = document.querySelector<HTMLElement>("#heroFarm");
  const home = document.querySelector<HTMLElement>("#home");
  if (!host || !home) return;
  const figure = host.closest<HTMLElement>("figure");
  const visibilityTarget = figure ?? host;
  let heroVisible = false;
  let started = false;
  let finishIntro: (() => void) | undefined;
  let resumeAmbient: (() => void) | undefined;
  let pauseAmbient: (() => void) | undefined;

  const isInViewport = () => {
    if (home.hidden) return false;
    const { top, right, bottom, left, width, height } = visibilityTarget.getBoundingClientRect();
    return width > 0 && height > 0 && top < innerHeight && right > 0 && bottom > 0 && left < innerWidth;
  };
  heroVisible = isInViewport();
  const visibility = "IntersectionObserver" in window
    ? new IntersectionObserver(([entry]) => {
        heroVisible = entry.isIntersecting;
        if (heroVisible && !home.hidden) resumeAmbient?.();
        else pauseAmbient?.();
      })
    : undefined;
  visibility?.observe(visibilityTarget);

  async function load() {
    if (started || home!.hidden) return;
    started = true;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    let playIntro = !reduced.matches;
    try { playIntro &&= !sessionStorage.getItem("pinetwin-intro"); } catch { /* private browsing */ }
    let overlay: HTMLElement | undefined;
    let readyToDock: (() => void) | undefined;
    let loadDeadline = 0;
    let frame = 0;
    const previousOverflow = document.body.style.overflow;
    const listeners = new AbortController();
    const finish = () => {
      cancelAnimationFrame(frame);
      clearTimeout(loadDeadline);
      overlay?.remove();
      overlay = undefined;
      document.body.style.overflow = previousOverflow;
      listeners.abort();
      finishIntro = undefined;
      readyToDock?.();
    };
    if (playIntro) {
      try { sessionStorage.setItem("pinetwin-intro", "1"); } catch { /* private browsing */ }
      overlay = document.createElement("div");
      overlay.className = "farm-intro";
      overlay.innerHTML = '<div class="farm-intro-copy">PineTwin<small>From field to digital twin</small></div><button class="farm-intro-skip" type="button">Skip intro</button>';
      document.body.append(overlay);
      document.body.style.overflow = "hidden";
      finishIntro = finish;
      overlay.querySelector("button")!.addEventListener("click", finish);
      addEventListener("resize", finish, { signal: listeners.signal });
      addEventListener("keydown", (event) => { if (event.key === "Escape") finish(); }, { signal: listeners.signal });
      // A slow model download must not hold the homepage hostage.
      loadDeadline = window.setTimeout(finish, 3500);
    }
    reduced.addEventListener("change", () => {
      if (reduced.matches) {
        finishIntro?.();
        pauseAmbient?.();
      } else resumeAmbient?.();
    });
    try {
      const [THREE, { GLTFLoader }] = await Promise.all([
        import("three"), import("three/addons/loaders/GLTFLoader.js"),
      ]);
      const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
      renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
      renderer.setClearColor(0, 0);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      const { scene: farm, animations } = await new GLTFLoader().loadAsync("/pineapple_farm_realistic.glb");
      // The outer trunks in the export extend past the edges of the soil.
      farm.getObjectByName("Trees")?.scale.set(0.86, 1, 1);
      farm.getObjectByName("Palms")?.scale.set(0.93, 1, 1);
      const scene = new THREE.Scene();
      // The 3:2 frame fits the 29-unit plantation at both ends of the turn.
      const camera = new THREE.OrthographicCamera(-15, 15, 10, -10, 0.1, 100);
      camera.position.set(0, 30, 40);
      camera.lookAt(0, 0, 0);
      const sun = new THREE.DirectionalLight(0xfff4dd, 3.1);
      sun.position.set(-12, 20, 10);
      scene.add(farm, sun, new THREE.HemisphereLight(0xeaf4ff, 0xb4a88c, 1.55));
      const canvas = renderer.domElement;
      canvas.setAttribute("aria-label", "Three-dimensional pineapple farm with crop rows, palms and a shed");
      canvas.setAttribute("role", "img");
      const swayPeriod = 30_000;
      const swayAmplitude = THREE.MathUtils.degToRad(14);
      const rotationAt = (ms: number) => -swayAmplitude * Math.sin(2 * Math.PI * ms / swayPeriod);
      const readings = figure ? Array.from(figure.querySelectorAll<HTMLElement>(".reading")) : [];
      // Each tag's dot marks a spot on the plantation. Unproject its resting position onto
      // the ground once, then re-project that point through the camera every frame so the
      // tag travels with the model instead of only echoing a fraction of its turn.
      const dotNdc = new THREE.Vector3();
      const dotWorld = new THREE.Vector3();
      const dotRay = new THREE.Ray();
      const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
      const toLocal = new THREE.Quaternion();
      let viewWidth = 0;
      let viewHeight = 0;
      let readingAnchors: Array<{ reading: HTMLElement; x: number; y: number; local: THREE.Vector3 }> = [];
      const refreshReadingAnchors = () => {
        if (!figure) return;
        viewWidth = host!.offsetWidth;
        viewHeight = host!.offsetHeight;
        const centerX = host!.offsetLeft + viewWidth / 2;
        const centerY = host!.offsetTop + viewHeight / 2;
        camera.updateMatrixWorld();
        toLocal.copy(farm.quaternion).invert();
        readingAnchors = readings.map((reading) => {
          const style = getComputedStyle(reading);
          const anchor = parseFloat(style.getPropertyValue("--anchor")) / 100;
          const lead = parseFloat(style.getPropertyValue("--lead")) * parseFloat(style.fontSize);
          // The dot hangs --lead below the card, or above it for the harvest tag.
          const x = reading.offsetLeft + anchor * reading.offsetWidth - centerX;
          const y = reading.classList.contains("harvest")
            ? reading.offsetTop - lead - centerY
            : reading.offsetTop + reading.offsetHeight + lead - centerY;
          dotNdc.set(x / (viewWidth / 2), -y / (viewHeight / 2), 0.5).unproject(camera);
          dotRay.origin.copy(dotNdc);
          camera.getWorldDirection(dotRay.direction);
          dotRay.intersectPlane(ground, dotWorld);
          return { reading, x, y, local: dotWorld.clone().applyQuaternion(toLocal) };
        });
      };
      const render = () => {
        readingAnchors.forEach(({ reading, x, y, local }) => {
          dotWorld.copy(local).applyQuaternion(farm.quaternion).project(camera);
          reading.style.setProperty(
            "translate",
            `${dotWorld.x * (viewWidth / 2) - x}px ${-dotWorld.y * (viewHeight / 2) - y}px`,
          );
        });
        renderer.render(scene, camera);
      };
      let ambientFrame = 0;
      let ambientRunning = false;
      let ambientElapsed = 0;
      let ambientStarted = 0;
      pauseAmbient = () => {
        if (ambientRunning) ambientElapsed = (ambientElapsed + performance.now() - ambientStarted) % swayPeriod;
        ambientRunning = false;
        cancelAnimationFrame(ambientFrame);
      };
      resumeAmbient = () => {
        if (reduced.matches || overlay || ambientRunning || home!.hidden || !heroVisible) return;
        ambientRunning = true;
        ambientStarted = performance.now();
        const turn = (now: number) => {
          if (!ambientRunning || home!.hidden || !heroVisible) {
            pauseAmbient?.();
            return;
          }
          farm.rotation.y = rotationAt(ambientElapsed + now - ambientStarted);
          render();
          ambientFrame = requestAnimationFrame(turn);
        };
        ambientFrame = requestAnimationFrame(turn);
      };
      function dock() {
        camera.zoom = 1;
        camera.updateProjectionMatrix();
        canvas.classList.remove("farm-intro-canvas");
        canvas.removeAttribute("style");
        host!.append(canvas);
        host!.classList.add("model-ready");
        host!.closest("figure")?.classList.add("readings-live");
        const size = new THREE.Vector2();
        const resizeObserver = new ResizeObserver(([{ contentRect: { width, height } }]) => {
          if (!width || !height || (size.x === width && size.y === height)) return;
          size.set(width, height);
          renderer.setSize(width, height, false);
          refreshReadingAnchors();
          render();
          resumeAmbient?.();
        });
        resizeObserver.observe(host!);
      }
      if (!overlay || home!.hidden) { dock(); return; }
      clearTimeout(loadDeadline);
      const mixer = new THREE.AnimationMixer(farm);
      for (const clip of animations) mixer.clipAction(clip).setLoop(THREE.LoopOnce, 1).play();
      readyToDock = () => {
        mixer.stopAllAction();
        dock();
      };
      const introOverlay = overlay;
      document.body.append(canvas);
      const width = Math.min(innerWidth * 0.88, innerHeight * 1.05, 1160);
      const height = width * 2 / 3;
      const left = (innerWidth - width) / 2;
      const top = (innerHeight - height) / 2;
      canvas.className = "farm-intro-canvas";
      Object.assign(canvas.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
      renderer.setSize(width, height, false);
      const begin = performance.now();
      const ease = (t: number) => t * t * (3 - 2 * t);
      function tick(now: number) {
        const elapsed = Math.max(0, now - begin);
        const opening = ease(Math.min(1, elapsed / 3400));
        mixer.setTime(elapsed / 1000);
        ambientElapsed = elapsed;
        farm.rotation.y = rotationAt(elapsed);
        camera.zoom = 0.82 + 0.18 * opening;
        camera.updateProjectionMatrix();
        render();
        if (elapsed >= 3400) {
          introOverlay.classList.add("morphing");
          const t = ease(Math.min(1, (elapsed - 3400) / 1600));
          const target = host!.getBoundingClientRect();
          canvas.style.transform = `translate(${(target.left - left) * t}px, ${(target.top - top) * t}px) scale(${1 + (target.width / width - 1) * t})`;
        }
        if (elapsed >= 5000) finish();
        else frame = requestAnimationFrame(tick);
      }
      frame = requestAnimationFrame(tick);
    } catch {
      // The hero stays model-only. Keep a quiet placeholder instead of restoring the old illustration.
      host!.classList.add("model-unavailable");
      host!.closest("figure")?.classList.add("readings-live");
      finishIntro?.();
    }
  }
  addEventListener("pagechange", () => {
    if (home.hidden) {
      finishIntro?.();
      pauseAmbient?.();
    } else {
      heroVisible = isInViewport();
      void load();
      resumeAmbient?.();
    }
  });
  void load();
}
