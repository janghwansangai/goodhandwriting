// 손 터치 거르기 (2026-12-13)
// 휴대폰·태블릿·터치 모니터에서 손바닥이나 받친 손이 화면에 닿아도 '쓰는 손가락(또는 펜)'만 글씨로 받습니다.
// 웹 앱은 기기의 손바닥 인식을 켤 수 없어서, 브라우저가 주는 단서로 직접 고릅니다.
//  - 접촉 크기(PointerEvent.width/height): 손바닥은 손가락보다 넓게 닿습니다. 크기를 못 재는 기기(많은 터치 모니터)는 1을 줍니다.
//  - 움직임: 글씨를 쓰는 손가락은 움직이고, 받친 손은 거의 가만히 있습니다.
//  - 취소(pointercancel): 기기(안드로이드 등)가 손바닥이라고 판단하면 터치를 취소합니다.
//  - 펜: 펜이 닿으면 그 순간 닿아 있던 손 터치는 손바닥입니다.
// 판단이 늦게 나도 되도록 터치마다 획을 따로 모아 두고, 손바닥으로 밝혀지면 그 획을 화면에서 지웁니다.
// 쓰기 판·칸 연습·도전 판이 이 파일 하나를 함께 씁니다. app.js보다 먼저 읽힙니다.
(function () {
  const STILL_PX = 6;          // 이보다 덜 움직였으면 '가만히 있는' 터치
  const DECIDE_PX = 10;        // 이만큼 움직이면 '쓰는' 터치
  const REST_MS = 300;         // 가만히 이 시간 넘게 닿아 있으면 받친 손
  const LONG_STILL_MS = 900;   // 혼자 닿았어도 이만큼 가만히 있다 떼면 점이 아니라 받친 손
  const SIZE_RATIO = 1.5;      // 함께 닿은 두 터치의 크기가 이만큼 차이 나면 큰 쪽이 손바닥
  const HARD_PALM = 80;        // 손가락 크기를 아직 모를 때 이보다 넓으면 손바닥(CSS px)
  const SETTING_KEY = 'ttoBakPalmGuard';
  const FINGER_KEY = 'ttoBakFingerSize';

  let enabled = localStorage.getItem(SETTING_KEY) !== 'off';
  let fingerSize = Number(localStorage.getItem(FINGER_KEY)) || 0;
  const fingerSamples = [];
  let inkContacts = 0;
  let inkingTimer = 0;
  const openPresses = new Map();
  let blockClickUntil = 0;

  const now = () => performance.now();
  const contactSize = (event) => Math.max(Number(event.width) || 0, Number(event.height) || 0);
  const sizeKnown = (size) => size > 2;
  const palmThreshold = () => (fingerSize >= 4 ? Math.max(fingerSize * 1.8, fingerSize + 18) : HARD_PALM);
  const isEraser = (event) => event.pointerType === 'pen' && (event.button === 5 || (event.buttons & 32) === 32);
  const samplesOf = (event) => {
    const list = typeof event.getCoalescedEvents === 'function' ? event.getCoalescedEvents() : [];
    return list.length ? list : [event];
  };

  // 손가락으로 쓴 획의 접촉 크기를 모아, 이 기기에서 손가락이 보통 얼마나 넓게 잡히는지 배웁니다.
  function learnFinger(contact) {
    if (contact.type !== 'touch' || contact.path < 15 || !sizeKnown(contact.size)) return;
    fingerSamples.push(contact.size);
    if (fingerSamples.length > 15) fingerSamples.shift();
    if (fingerSamples.length < 5) return;
    const sorted = [...fingerSamples].sort((a, b) => a - b);
    fingerSize = Math.round(sorted[Math.floor(sorted.length / 2)]);
    localStorage.setItem(FINGER_KEY, String(fingerSize));
  }

  // 글씨를 쓰는 동안: 받친 손에 화면이 밀리거나(touch-action) 글자가 선택되지 않게 하고, 버튼이 눌리지 않게 합니다.
  function inkContactChanged(delta) {
    inkContacts = Math.max(0, inkContacts + delta);
    if (delta > 0) {
      openPresses.forEach((_, id) => openPresses.set(id, true));
      clearTimeout(inkingTimer);
      document.documentElement.classList.add('inking');
    } else if (!inkContacts) {
      clearTimeout(inkingTimer);
      inkingTimer = setTimeout(() => document.documentElement.classList.remove('inking'), 700);
    }
  }
  const onInkCanvas = (target) => Boolean(target?.closest?.('[data-ink]'));
  // 버튼 누름마다 '글씨를 쓰는 동안 눌렸는지'와 '손바닥만큼 넓게 닿았는지'를 기억합니다.
  const pressSizes = new Map();
  document.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse' || onInkCanvas(event.target)) return;
    openPresses.set(event.pointerId, inkContacts > 0);
    pressSizes.set(event.pointerId, contactSize(event));
  }, true);
  document.addEventListener('pointermove', (event) => {
    if (pressSizes.has(event.pointerId)) pressSizes.set(event.pointerId, Math.max(pressSizes.get(event.pointerId), contactSize(event)));
  }, { capture: true, passive: true });
  document.addEventListener('pointerup', (event) => {
    const palmSized = event.pointerType === 'touch' && (pressSizes.get(event.pointerId) || 0) > palmThreshold();
    if ((openPresses.get(event.pointerId) || palmSized) && enabled) blockClickUntil = now() + 600;
    openPresses.delete(event.pointerId);
    pressSizes.delete(event.pointerId);
  }, true);
  document.addEventListener('pointercancel', (event) => { openPresses.delete(event.pointerId); pressSizes.delete(event.pointerId); }, true);
  document.addEventListener('click', (event) => {
    if (now() > blockClickUntil || onInkCanvas(event.target)) return;
    blockClickUntil = 0;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  // 쓰기 화면에서 손가락 두 개(손가락+손바닥)가 닿아 화면이 확대·축소되지 않게 합니다.
  // Chrome·안드로이드는 CSS touch-action으로 막고, iPhone·iPad Safari는 확대 제스처 이벤트를 막아야 합니다.
  const noZoomArea = (target) => document.documentElement.classList.contains('inking')
    || Boolean(document.querySelector('dialog.board-dialog[open]'))
    || Boolean(target?.closest?.('[data-no-zoom], [data-ink]'));
  ['gesturestart', 'gesturechange'].forEach((type) => document.addEventListener(type, (event) => {
    if (noZoomArea(event.target)) event.preventDefault();
  }, { passive: false }));
  // 길게 누르면 뜨는 메뉴(안드로이드·윈도우 터치)를 쓰기 판에서는 띄우지 않습니다.
  document.addEventListener('contextmenu', (event) => { if (onInkCanvas(event.target)) event.preventDefault(); }, true);

  // board: { ready(), allow(event), point(event), draw(points, from), redraw(liveStrokes), commit(points), start?(), erase?(event) }
  function attach(canvas, board) {
    const contacts = new Map();
    canvas.dataset.ink = '';
    // iPhone·iPad Safari: 판 가장자리에서 시작한 획이 '뒤로 가기' 밀기로 바뀌지 않게 합니다.
    canvas.addEventListener('touchstart', (event) => event.preventDefault(), { passive: false });

    const alive = (contact) => contact.state === 'writer' || contact.state === 'pending';
    const others = (contact) => [...contacts.values()].filter((other) => other !== contact && alive(other));
    const live = () => [...contacts.values()].filter((contact) => contact.state === 'writer').map((contact) => contact.points);
    // 받친 손: 닿고 나서 REST_MS 동안 거의 움직이지 않은 터치. 쓰다가 잠깐 멈춘 손가락은 처음에 움직였으니 여기에 들지 않습니다.
    const resting = (contact, time) => (contact.movedAt ?? time) - contact.start >= REST_MS;
    const movedSince = (contact, since) => contact.path - (since.baseline.get(contact.id) ?? contact.path);

    function promote(contact) {
      contact.state = 'writer';
      board.start?.();
      board.draw(contact.points, 0);
      contact.drawn = contact.points.length;
    }
    function reject(contact) {
      const wasWriter = contact.state === 'writer';
      contact.state = 'palm';
      if (wasWriter) board.redraw(live());
    }
    // 크기가 확실히 다르면 큰 쪽을 손바닥으로 봅니다. 결정했으면 true.
    function compareSize(contact) {
      if (!sizeKnown(contact.size)) return false;
      for (const other of others(contact)) {
        if (other.type !== 'touch' || !sizeKnown(other.size)) continue;
        if (contact.size >= other.size * SIZE_RATIO) { reject(contact); return true; }
        if (other.size >= contact.size * SIZE_RATIO) reject(other);
      }
      return false;
    }
    // 함께 닿은 터치 가운데 누가 쓰는 손가락인지 다시 봅니다.
    function reconsider(time) {
      const touches = [...contacts.values()].filter((contact) => contact.type === 'touch' && alive(contact));
      touches.forEach((contact) => { if (alive(contact) && resting(contact, time) && others(contact).length) reject(contact); });
      touches.filter((contact) => contact.state === 'pending').forEach((pending) => {
        if (pending.state !== 'pending') return;
        const rivals = others(pending);
        if (!rivals.length) {
          if (pending.path >= DECIDE_PX && !resting(pending, time)) promote(pending);
          else if (resting(pending, time)) reject(pending);
          return;
        }
        if (pending.path >= DECIDE_PX && rivals.every((rival) => movedSince(rival, pending) < STILL_PX)) {
          rivals.forEach(reject);
          promote(pending);
        } else if (rivals.some((rival) => rival.state === 'writer' && movedSince(rival, pending) >= DECIDE_PX)) {
          reject(pending);
        }
      });
    }

    function classify(contact) {
      if (contact.type === 'pen') {
        contacts.forEach((other) => { if (other !== contact && other.type === 'touch' && alive(other)) reject(other); });
        promote(contact);
        return;
      }
      if (contact.type !== 'touch' || !enabled) {
        if ([...contacts.values()].some((other) => other !== contact && other.state === 'writer')) contact.state = 'ignored';
        else promote(contact);
        return;
      }
      if (contact.size > palmThreshold()) { contact.state = 'palm'; return; }
      if (compareSize(contact)) return;
      others(contact).forEach((other) => { if (other.type === 'touch' && resting(other, contact.start)) reject(other); });
      if (others(contact).length) contact.state = 'pending';
      else promote(contact);
    }

    canvas.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      if (!board.ready() || !board.allow(event)) return;
      try { canvas.setPointerCapture(event.pointerId); } catch { /* 캡처를 못 해도 계속 씁니다. */ }
      if (isEraser(event)) {
        contacts.set(event.pointerId, { id: event.pointerId, type: 'pen', state: 'eraser' });
        inkContactChanged(1);
        board.erase?.(event);
        return;
      }
      const contact = {
        id: event.pointerId,
        type: event.pointerType || 'mouse',
        state: 'pending',
        points: [board.point(event)],
        drawn: 0,
        start: now(),
        x: event.clientX,
        y: event.clientY,
        path: 0,
        size: contactSize(event),
        baseline: new Map([...contacts.values()].map((other) => [other.id, other.path ?? 0]))
      };
      contacts.set(contact.id, contact);
      inkContactChanged(1);
      classify(contact);
    });

    canvas.addEventListener('pointermove', (event) => {
      const contact = contacts.get(event.pointerId);
      if (!contact) return;
      if (contact.state === 'eraser') return board.erase?.(event);
      if (!alive(contact)) return;
      event.preventDefault();
      samplesOf(event).forEach((sample) => {
        contact.points.push(board.point(sample));
        contact.path += Math.hypot(sample.clientX - contact.x, sample.clientY - contact.y);
        contact.x = sample.clientX;
        contact.y = sample.clientY;
        contact.size = Math.max(contact.size, contactSize(sample));
      });
      if (contact.movedAt === undefined && contact.path >= STILL_PX) contact.movedAt = now();
      if (contact.type === 'touch' && enabled) {
        if (contact.size > palmThreshold()) reject(contact);
        else compareSize(contact);
        reconsider(now());
      }
      if (contact.state === 'writer' && contact.drawn < contact.points.length) {
        board.draw(contact.points, Math.max(1, contact.drawn));
        contact.drawn = contact.points.length;
      }
    });

    function finish(event, cancelled) {
      const contact = contacts.get(event.pointerId);
      if (!contact) return;
      contacts.delete(contact.id);
      inkContactChanged(-1);
      const time = now();
      if (contact.state === 'pending' && enabled) {
        // 받친 손이 있는 채로 톡 찍은 점(마침표 등)은 글씨입니다.
        const rivals = others(contact);
        if (!cancelled && contact.path < DECIDE_PX && time - contact.start < REST_MS && rivals.every((rival) => movedSince(rival, contact) < STILL_PX)) {
          rivals.forEach(reject);
          promote(contact);
        }
      }
      if (contact.state === 'writer') {
        const touch = contact.type === 'touch' && enabled;
        const palmLike = touch && (cancelled || contact.size > palmThreshold() || (contact.path < STILL_PX && time - contact.start > LONG_STILL_MS));
        if (palmLike) {
          board.redraw(live());
        } else {
          learnFinger(contact);
          board.commit(contact.points);
        }
      }
      reconsider(time);
    }
    canvas.addEventListener('pointerup', (event) => finish(event, false));
    canvas.addEventListener('pointercancel', (event) => finish(event, true));
    canvas.addEventListener('lostpointercapture', (event) => finish(event, false));

    return {
      live,
      // 판을 닫거나 지울 때 쓰던 획을 버립니다.
      reset() {
        contacts.forEach(() => inkContactChanged(-1));
        contacts.clear();
      }
    };
  }

  window.InkGuard = {
    attach,
    get enabled() { return enabled; },
    setEnabled(value) {
      enabled = Boolean(value);
      localStorage.setItem(SETTING_KEY, enabled ? 'on' : 'off');
    },
    get fingerSize() { return fingerSize; }
  };
})();
