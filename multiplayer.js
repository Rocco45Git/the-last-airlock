/*
 * THE LAST AIRLOCK — player-hosted WebRTC multiplayer transport + lobby.
 * Load PeerJS 1.5.4 from jsDelivr on demand; no game HTML is modified by this file.
 * Exposes window.AirlockMultiplayer. A Three.js instance and game-state adapters
 * are supplied by the importing game module (see integration notes in the report).
 */
(() => {
  'use strict';
  const VERSION = 1;
  const PEERJS_URL = 'https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js';
  const PUBLIC_ROOM_ID = 'airlock-public-v1';
  const MAX_PLAYERS = 5; // host plus four guests
  const POSE_INTERVAL = 80;
  const ROOM_PREFIX = 'airlock-';
  const finite = n => Number.isFinite(Number(n));
  const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
  const vec = (v, fallback = { x: 0, y: 0, z: 0 }) => ({
    x: finite(v?.x) ? clamp(Number(v.x), -1000, 1000) : fallback.x,
    y: finite(v?.y) ? clamp(Number(v.y), -100, 100) : fallback.y,
    z: finite(v?.z) ? clamp(Number(v.z), -1000, 1000) : fallback.z
  });
  const safeText = (s, n = 20) => String(s || '').replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, n) || 'Player';
  let peerLoader;
  function loadPeerJS() {
    if (window.Peer) return Promise.resolve(window.Peer);
    if (peerLoader) return peerLoader;
    peerLoader = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = PEERJS_URL;
      script.async = true;
      script.onload = () => window.Peer ? resolve(window.Peer) : reject(new Error('PeerJS did not load'));
      script.onerror = () => reject(new Error('Could not load PeerJS from jsDelivr'));
      document.head.appendChild(script);
    });
    return peerLoader;
  }

  class Avatar {
    constructor(THREE, scene, name, color) {
      this.THREE = THREE;
      this.root = new THREE.Group();
      this.root.name = `remote-player-${name}`;
      this.root.visible = false;

      // A compact, low-poly hazmat scavenger: dark workwear, plated harness,
      // sealed mask and a restrained player-colour beacon. No external assets.
      const cloth = new THREE.MeshStandardMaterial({ color: 0x34413d, roughness: .94 });
      const deep = new THREE.MeshStandardMaterial({ color: 0x151d1c, roughness: .9 });
      const armor = new THREE.MeshStandardMaterial({ color: 0x59615c, roughness: .72, metalness: .28 });
      const accent = new THREE.MeshStandardMaterial({ color, roughness: .62, emissive: color, emissiveIntensity: .12 });
      const rubber = new THREE.MeshStandardMaterial({ color: 0x101514, roughness: .86 });
      const metal = new THREE.MeshStandardMaterial({ color: 0x9aa49e, roughness: .48, metalness: .55 });
      const lens = new THREE.MeshStandardMaterial({ color: 0xff7a32, roughness: .24, metalness: .12, emissive: 0xb9330c, emissiveIntensity: .8 });
      const geometry = {
        torso: new THREE.CapsuleGeometry(.245, .48, 3, 7),
        sphere: new THREE.SphereGeometry(1, 9, 7),
        smallSphere: new THREE.SphereGeometry(1, 7, 6),
        limb: new THREE.CylinderGeometry(.072, .09, 1, 7),
        forearm: new THREE.CylinderGeometry(.055, .073, 1, 7),
        strap: new THREE.BoxGeometry(.075, .5, .045),
        plate: new THREE.BoxGeometry(.34, .34, .07),
        mask: new THREE.BoxGeometry(.29, .18, .08),
        grille: new THREE.BoxGeometry(.12, .018, .018),
        pouch: new THREE.BoxGeometry(.15, .17, .13),
        boot: new THREE.BoxGeometry(.18, .12, .29),
        belt: new THREE.BoxGeometry(.46, .10, .27),
        buckle: new THREE.BoxGeometry(.09, .065, .035)
      };
      const add = (geo, mat, pos, scale) => {
        const m = new THREE.Mesh(geo, mat);
        m.position.set(pos[0], pos[1], pos[2]);
        if (scale) m.scale.set(scale[0], scale[1], scale[2]);
        this.root.add(m);
        return m;
      };
      add(geometry.torso, cloth, [0, .99, 0]);
      add(geometry.sphere, armor, [0, 1.08, .105], [.32, .40, .18]);
      add(geometry.plate, accent, [0, 1.12, .214], [1, .92, .34]);
      add(geometry.belt, deep, [0, .72, .01]);
      add(geometry.buckle, metal, [0, .72, .158]);
      for (const side of [-1, 1]) {
        add(geometry.strap, rubber, [side * .205, 1.08, .16], [1, .92, 1]);
        add(geometry.pouch, deep, [side * .255, .78, .115]);
        add(geometry.sphere, armor, [side * .34, 1.34, .015], [.23, .16, .22]);
        add(geometry.smallSphere, accent, [side * .34, 1.35, .205], [.11, .045, .025]);
        add(geometry.limb, cloth, [side * .16, .43, 0], [1, .48, 1]);
        add(geometry.boot, rubber, [side * .16, .10, .045]);
        add(geometry.sphere, armor, [side * .16, .16, .12], [.10, .045, .14]);
      }
      // Helmet/hood group is position-tracked from the camera when supplied.
      this.head = new THREE.Group();
      this.head.position.set(0, 1.61, .015);
      this.root.add(this.head);
      const h = (geo, mat, pos, scale) => {
        const m = new THREE.Mesh(geo, mat);
        m.position.set(pos[0], pos[1], pos[2]);
        if (scale) m.scale.set(scale[0], scale[1], scale[2]);
        this.head.add(m);
        return m;
      };
      h(geometry.sphere, cloth, [0, .005, 0], [.215, .245, .19]);
      h(geometry.sphere, armor, [0, .105, .005], [.225, .15, .20]);
      h(geometry.mask, rubber, [0, -.065, .164]);
      h(geometry.sphere, deep, [0, -.105, .205], [.105, .085, .055]);
      for (const side of [-1, 1]) {
        h(geometry.sphere, metal, [side * .087, .052, .173], [.072, .057, .035]);
        h(geometry.sphere, lens, [side * .087, .052, .201], [.042, .034, .018]);
        h(geometry.sphere, armor, [side * .172, -.068, .035], [.055, .085, .08]);
        h(geometry.sphere, accent, [side * .174, -.068, .105], [.032, .045, .018]);
        h(geometry.smallSphere, metal, [side * .125, -.105, .219], [.013, .013, .009]);
      }
      for (let i = 0; i < 3; i++) h(geometry.grille, metal, [0, -.075 + i * .028, .218]);
      // A small rear canister and hose sell the industrial suit without a heavy rig.
      h(geometry.sphere, armor, [0, -.06, -.16], [.09, .13, .08]);
      h(geometry.sphere, accent, [0, -.08, -.228], [.035, .045, .018]);

      this.hands = [-1, 1].map(side => {
        const hand = add(geometry.sphere, rubber, [side * .48, .91, .035], [.105, .09, .12]);
        add(geometry.sphere, armor, [side * .48, 1.00, .025], [.105, .055, .10]);
        return hand;
      });
      this.armSegments = [-1, 1].map((side, i) => {
        const upper = new THREE.Mesh(geometry.limb, cloth);
        const lower = new THREE.Mesh(geometry.forearm, armor);
        const elbow = new THREE.Mesh(geometry.sphere, cloth);
        elbow.scale.set(.083, .085, .083);
        this.root.add(upper, lower, elbow);
        return { side, upper, lower, elbow, index: i };
      });
      this._poseArms();

      this.label = this.makeLabel(THREE, safeText(name));
      this.label.position.set(0, 2.19, 0);
      this.root.add(this.label);
      scene.add(this.root);
      this.target = null;
      this.attackUntil = 0;
      this.attackStarted = 0;
      this.attackDuration = 2650;
      this.attackPosition = null;
      this.attackHidden = false;
      this.attackWasVisible = false;
      this.knockUntil = 0;
    }
    _segment(mesh, from, to) {
      const delta = new this.THREE.Vector3().subVectors(to, from);
      mesh.position.copy(from).addScaledVector(delta, .5);
      mesh.scale.y = Math.max(.001, delta.length());
      mesh.quaternion.setFromUnitVectors(new this.THREE.Vector3(0, 1, 0), delta.normalize());
    }
    _poseArms() {
      const T = this.target;
      for (let i = 0; i < 2; i++) {
        const side = i ? 1 : -1;
        const shoulder = new this.THREE.Vector3(side * .32, 1.34, .015);
        const wrist = this.hands[i].position;
        const elbow = new this.THREE.Vector3(side * .43, Math.min(1.22, (shoulder.y + wrist.y) * .5), (shoulder.z + wrist.z) * .5 + .035);
        const arm = this.armSegments[i];
        arm.elbow.position.copy(elbow);
        this._segment(arm.upper, shoulder, elbow);
        this._segment(arm.lower, elbow, wrist);
      }
    }
    makeLabel(THREE, name) {
      const canvas = document.createElement('canvas'); canvas.width = 384; canvas.height = 80;
      const c = canvas.getContext('2d'); c.fillStyle = 'rgba(3,12,14,.78)'; c.roundRect(4, 8, 376, 64, 16); c.fill();
      c.fillStyle = '#b9ffe4'; c.font = 'bold 34px system-ui'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(name, 192, 40, 350);
      const tex = new THREE.CanvasTexture(canvas); tex.colorSpace = THREE.SRGBColorSpace;
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
      sprite.scale.set(.95, .2, 1); return sprite;
    }
    setTarget(pose) {
      this.target = pose;
      if (!this.root.visible) {
        this.root.position.set(pose.position.x, pose.position.y, pose.position.z);
        this.root.rotation.y = pose.yaw;
        this.root.visible = true;
      }
    }
    playAttack(position, duration = 2650) {
      this.attackPosition = position ? { x: position.x, y: 0, z: position.z } : null;
      this.attackStarted = performance.now();
      // Duration is milliseconds here. Keep the remote suit hidden while the
      // duplicated cinematic victim is rendered by the game, then restore it.
      this.attackDuration = clamp(Number(duration) || 0, 0, 12000);
      this.attackUntil = this.attackStarted + this.attackDuration;
      this.attackWasVisible = this.root.visible;
      this.attackHidden = this.attackWasVisible;
      if (this.attackHidden) this.root.visible = false;
      return true;
    }
    playKnockdown(duration = 3000) { this.knockUntil = performance.now() + Math.max(0, Math.min(3000, Number(duration) || 3000)); }
    update() {
      if (!this.target) return;
      const T = this.target, root = this.root, now = performance.now();
      if (this.attackHidden && now >= this.attackUntil) {
        root.visible = this.attackWasVisible;
        this.attackHidden = false;
        this.attackUntil = 0;
      }
      const attacking = now < this.attackUntil;
      if (attacking) {
        if (this.attackPosition) root.position.lerp(new this.THREE.Vector3(this.attackPosition.x, 0, this.attackPosition.z), .35);
        const elapsed = (now - this.attackStarted) / 1000;
        const fall = Math.max(0, Math.min(1, elapsed / .46));
        const rise = Math.max(0, Math.min(1, (elapsed - 2.05) / .46));
        root.rotation.z = 1.32 * fall * (1 - rise);
        root.position.y = .025 + Math.max(0, Math.sin(elapsed * 17)) * .025 * (elapsed < 2.05 ? 1 : 0);
        root.updateMatrixWorld(true);
        this._poseArms();
        return;
      }
      if (now < this.knockUntil) { root.rotation.z += (1.12 - root.rotation.z) * .24; root.position.y = 0; }
      else { root.rotation.z *= .72; root.position.y *= .72; }
      root.position.lerp(new this.THREE.Vector3(T.position.x, T.position.y, T.position.z), .24);
      let d = T.yaw - root.rotation.y;
      d = Math.atan2(Math.sin(d), Math.cos(d)); root.rotation.y += d * .24;
      root.updateMatrixWorld(true);
      // These are world-space positions from the sender; convert them to this
      // smoothed body-root's local space. No head/hand rotation is fabricated.
      if (T.head) this.head.position.lerp(root.worldToLocal(new this.THREE.Vector3(T.head.x, T.head.y, T.head.z)), .28);
      for (let i = 0; i < 2; i++) if (T.hands?.[i]) {
        const local = root.worldToLocal(new this.THREE.Vector3(T.hands[i].x, T.hands[i].y, T.hands[i].z));
        this.hands[i].position.lerp(local, .3);
      }
      this._poseArms();
    }
    dispose() {
      this.root.parent?.remove(this.root);
      const geometries = new Set(), materials = new Set(), textures = new Set();
      this.root.traverse(o => {
        if (o.geometry) geometries.add(o.geometry);
        for (const material of (Array.isArray(o.material) ? o.material : [o.material])) if (material) {
          materials.add(material);
          if (material.map) textures.add(material.map);
        }
      });
      for (const texture of textures) texture.dispose?.();
      for (const geometry of geometries) geometry.dispose?.();
      for (const material of materials) material.dispose?.();
    }
  }
  class AirlockMultiplayer {
    constructor(options = {}) {
      this.THREE = options.THREE; this.scene = options.scene;
      this.getGameState = options.getGameState || (() => ({}));
      this.getLevelData = options.getLevelData || (() => null); this.applyLevel = options.applyLevel || null; this.validateWelcome = options.validateWelcome || (() => '');
      this.applyGameState = options.applyGameState || (() => {});
      this.onAction = options.onAction || (() => null);
      this.onPlayerJoined = options.onPlayerJoined || (() => {});
      this.onPlayerLeft = options.onPlayerLeft || (() => {});
      this.onStatus = options.onStatus || (() => {});
      this.peer = null; this.role = 'offline'; this.roomCode = ''; this.roomKind = '';
      this.connections = new Map(); this.players = new Map(); this.avatars = new Map(); this.pendingAttacks = new Map(); this.pendingKnockdowns = new Map();
      this.localName = 'Player'; this.localPose = null; this.lastPoseAt = 0;
      this.lastActionAt = new Map(); this.stateTimer = 0; this.closed = false;
      this.ui = null; this.statusNode = null; this.roomNode = null;
      this.bindBeforeUnload = () => this.destroy(false);
    }
    isHost() { return this.role === 'host'; }
    isGuest() { return this.role === 'guest'; }
    isOnline() { return this.role === 'host' || this.role === 'guest'; }
    install() { this._makeLobby(); window.addEventListener('beforeunload', this.bindBeforeUnload); return this; }
    _status(text, bad = false) {
      if (this.statusNode) { this.statusNode.textContent = text; this.statusNode.style.color = bad ? '#ff7886' : '#8affd2'; }
      this.onStatus(text, bad);
    }
    _makeLobby() {
      if (document.getElementById('airlock-mp-launch')) return;
      const style = document.createElement('style'); style.textContent = `
        #airlock-mp-launch{position:fixed;right:18px;top:66px;z-index:12;pointer-events:auto;border:1px solid #8affd277;background:#071014ed;color:#aaffdc;border-radius:9px;padding:9px 12px;font:700 11px system-ui;letter-spacing:.08em}
        #airlock-mp{position:fixed;inset:0;z-index:20;display:none;place-items:center;background:#020608d9;pointer-events:auto;font:14px/1.45 system-ui;color:#e6f5f0}
        #airlock-mp .mp-card{width:min(470px,calc(100vw - 28px));padding:24px;border:1px solid #8affd255;background:#081216f5;border-radius:14px;box-shadow:0 18px 70px #000b}
        #airlock-mp h2{margin:0 0 6px;color:#8affd2;font-size:17px;letter-spacing:.1em}#airlock-mp p{color:#abc0bf;font-size:12px}
        #airlock-mp input{width:100%;margin:5px 0;padding:11px;border-radius:7px;border:1px solid #ffffff2d;background:#03090c;color:#effff9;font:inherit}
        #airlock-mp button{pointer-events:auto;cursor:pointer;border:1px solid #8affd255;background:#0d211d;color:#c8ffe9;border-radius:7px;padding:9px 11px;margin:4px;font:700 11px system-ui;letter-spacing:.04em}
        #airlock-mp button:hover{background:#17352d}#airlock-mp .mp-row{display:flex;flex-wrap:wrap;margin:7px -4px}#airlock-mp .mp-status{min-height:22px;color:#8affd2;font-size:12px}#airlock-mp .mp-code{font-size:20px;letter-spacing:.15em;color:#fff;word-break:break-all}
        #airlock-mp .mp-close{float:right}#airlock-mp .mp-note{font-size:11px;color:#849b9b}
      `; document.head.appendChild(style);
      const launch = document.createElement('button'); launch.id = 'airlock-mp-launch'; launch.textContent = 'MULTIPLAYER'; launch.onclick = () => { this.ui.style.display = 'grid'; };
      document.body.appendChild(launch);
      const overlay = document.createElement('div'); overlay.id = 'airlock-mp';
      overlay.innerHTML = `<div class="mp-card"><button class="mp-close" data-do="close">CLOSE</button><h2>PLAYER-HOSTED MULTIPLAYER</h2><p>Up to 4 guests. One player hosts the session and must stay connected.</p><div class="mp-row"><input id="mp-name" maxlength="20" placeholder="Display name (optional)" autocomplete="nickname"></div><div class="mp-row"><button data-do="solo">SINGLE PLAYER</button><button data-do="host-public">HOST PUBLIC ROOM</button><button data-do="join-public">JOIN PUBLIC ROOM</button></div><div class="mp-row"><button data-do="host-private">HOST PRIVATE ROOM</button></div><div class="mp-row"><input id="mp-code-input" maxlength="24" placeholder="Enter a private room code" autocomplete="off"><button data-do="join-private">JOIN WITH CODE</button></div><div class="mp-status" id="mp-status">Offline</div><div class="mp-code" id="mp-code"></div><div id="mp-roster"></div><p class="mp-note">WebRTC peer-to-peer. Public room is one shared slot; private codes are random and should be shared only with invited players. Network/NAT restrictions can prevent a connection.</p></div>`;
      document.body.appendChild(overlay); this.ui = overlay; this.statusNode = overlay.querySelector('#mp-status'); this.roomNode = overlay.querySelector('#mp-code');
      overlay.addEventListener('click', e => { const b = e.target.closest('[data-do]'); if (!b) return; const action = b.dataset.do; if (action === 'close') overlay.style.display = 'none'; else if (action === 'solo') { this.destroy(); this._status('Offline — single player'); this.roomNode.textContent = ''; } else if (action === 'host-public') this.startHost('public'); else if (action === 'join-public') this.joinPublic(); else if (action === 'host-private') this.startHost('private'); else if (action === 'join-private') this.joinPrivate(overlay.querySelector('#mp-code-input').value); });
      overlay.addEventListener('click', e => { if (e.target === overlay) overlay.style.display = 'none'; });
    }
    async startHost(kind = 'private') {
      this.destroy(); this.closed = false; this.role = 'host'; this.roomKind = kind;
      this.localName = safeText(this.ui.querySelector('#mp-name').value);
      const code = kind === 'public' ? 'PUBLIC' : this._newCode(); this.roomCode = code;
      const peerId = kind === 'public' ? PUBLIC_ROOM_ID : this._idForCode(code);
      this.roomNode.textContent = kind === 'public' ? 'PUBLIC ROOM' : `ROOM CODE: ${code}`;
      this._status('Loading peer connection…');
      try { const Peer = await loadPeerJS(); if (this.closed) return; this.peer = new Peer(peerId, { debug: 1 });
        this.peer.on('open', id => { this._status(`Hosting · ${kind} · ${id}`); this._beginStateHeartbeat(); });
        this.peer.on('connection', conn => this._acceptConnection(conn));
        this.peer.on('error', err => this._peerError(err));
        this.peer.on('disconnected', () => this._status('Signalling disconnected; room may no longer be reachable', true));
        this.peer.on('close', () => { if (!this.closed) this._hostEnded('Host connection closed'); });
      } catch (e) { this._fail(`Could not start host: ${e.message}`); }
    }
    async joinPublic() { await this._joinPeer(PUBLIC_ROOM_ID, 'PUBLIC'); }
    async joinPrivate(code) {
      const normalized = String(code || '').toUpperCase().replace(/[^A-HJ-NP-Z2-9]/g, '');
      if (normalized.length !== 4 && normalized.length !== 12) { this._status('Enter the 4-character private code (or a 12-character older code)', true); return; }
      await this._joinPeer(this._idForCode(normalized), normalized);
    }
    async _joinPeer(id, code) {
      this.destroy(); this.closed = false; this.role = 'guest'; this.roomKind = code === 'PUBLIC' ? 'public' : 'private';
      this.roomCode = code; this.localName = safeText(this.ui.querySelector('#mp-name').value);
      this.roomNode.textContent = code === 'PUBLIC' ? 'JOINING PUBLIC ROOM' : `CODE: ${code}`;
      this._status('Connecting to host…');
      try { const Peer = await loadPeerJS(); if (this.closed) return; this.peer = new Peer(undefined, { debug: 1 });
        this.peer.on('open', () => { if (this.closed) return; const conn = this.peer.connect(id, { reliable: true, serialization: 'json', metadata: { name: this.localName } }); this._watchGuestConnection(conn); });
        this.peer.on('error', err => this._peerError(err));
        this.peer.on('disconnected', () => this._status('Signalling disconnected; existing data connection may continue', true));
        this.peer.on('close', () => { if (!this.closed) this._hostEnded('Connection closed'); });
      } catch (e) { this._fail(`Could not connect: ${e.message}`); }
    }
    _newCode() {
      const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; const bytes = new Uint8Array(4); crypto.getRandomValues(bytes);
      return Array.from(bytes, b => alphabet[b % alphabet.length]).join('');
    }
    _idForCode(code) { return ROOM_PREFIX + code.toLowerCase(); }
    _acceptConnection(conn) {
      if (!this.isHost() || this.closed) { conn.close(); return; }
      if (this.connections.size >= MAX_PLAYERS - 1) { conn.on('open', () => { conn.send({ v: VERSION, type: 'reject', reason: 'Room is full (5 players maximum).' }); setTimeout(() => conn.close(), 100); }); return; }
      conn.on('open', () => {
        const name = safeText(conn.metadata?.name || 'Player');
        this.connections.set(conn.peer, conn); this.players.set(conn.peer, { id: conn.peer, name });
        this._wireHostConnection(conn); this._sendWelcome(conn);
        this._notifyJoined(conn.peer, name); this._roster(); this._broadcast({ type: 'player-joined', player: { id: conn.peer, name } }, conn.peer);
        this._status(`Hosting · ${this.connections.size + 1}/${MAX_PLAYERS} players`);
      });
    }
    _watchGuestConnection(conn) {
      conn.on('open', () => { if (this.closed) return; this._status('Connected to signalling; waiting for host…'); });
      conn.on('data', msg => this._receiveGuest(msg));
      conn.on('close', () => this._hostEnded('Host session ended or connection lost'));
      conn.on('error', err => this._status(`Connection error: ${err.message || err}`, true));
      this.guestConn = conn;
    }
    _wireHostConnection(conn) {
      conn.on('data', msg => this._receiveHost(conn, msg));
      conn.on('close', () => this._removePlayer(conn.peer, 'disconnected'));
      conn.on('error', () => this._removePlayer(conn.peer, 'connection error'));
    }
    _sendWelcome(conn) {
      const roster = [{ id: 'host', name: this.localName }, ...Array.from(this.players.values())];
      const poses = Object.fromEntries(this._playersPosEntries());
      // Include the host's latest pose in the welcome packet so a newly joined
      // guest can draw the host immediately, without waiting for the next tick.
      if (this.localPose) poses.host = this.localPose;
      let level=null;try{level=this.getLevelData?.()||null;}catch(e){console.error('getLevelData failed',e);}conn.send({ v: VERSION, type: 'welcome', id: conn.peer, hostId: this.peer?.id, roster, game: this._snapshot(), level, levelRequired:!!level, poses });
    }
    *_playersPosEntries() { for (const [id, p] of this.players) if (p.pose) yield [id, p.pose]; }
    _snapshot() { try { const s = this.getGameState(); return s && typeof s === 'object' ? s : {}; } catch (e) { console.error('getGameState failed', e); return {}; } }
    _receiveHost(conn, msg) {
      if (!msg || msg.v !== VERSION || typeof msg.type !== 'string') return;
      const id = conn.peer, player = this.players.get(id); if (!player) return;
      if (msg.type === 'pose') {
        const now = performance.now(); if (now - (player.lastPoseAt || 0) < 35) return;
        player.lastPoseAt = now;
        const nextPose = this._cleanPose(msg.pose); if (!nextPose) return;
        if (player.pose) player.previousPose = player.pose;
        player.pose = nextPose;
        this._upsertAvatar(id, player.name, player.pose); this._broadcast({ type: 'pose', id, pose: player.pose }, id);
      } else if (msg.type === 'action') {
        const now = performance.now(), prev = this.lastActionAt.get(id) || 0; if (now - prev < 100) return; this.lastActionAt.set(id, now);
        Promise.resolve().then(() => this.onAction(id, msg.action)).then(result => {
          if (result === false || result?.accepted === false) { conn.send({ v: VERSION, type: 'action-result', actionId: msg.actionId, accepted: false, reason: result?.reason || 'Action rejected' }); return; }
          const payload = result && typeof result === 'object' ? result : {};
          this._broadcast({ type: 'event', event: payload.event || { kind: 'action', action: msg.action }, state: payload.state || this._snapshot(), actionId: msg.actionId });
        }).catch(err => { console.error('Host action handler failed', err); conn.send({ v: VERSION, type: 'action-result', actionId: msg.actionId, accepted: false, reason: 'Host rejected action' }); });
      } else if (msg.type === 'leave') conn.close();
    }
    _receiveGuest(msg) {
      if (!msg || msg.v !== VERSION || typeof msg.type !== 'string') return;
      if (msg.type === 'reject') { this._fail(msg.reason || 'Room rejected the connection'); return; }
      if (msg.type === 'welcome') {
        this.myId = msg.id; this.hostId = msg.hostId; this.roster = msg.roster || [];
        const welcomeError=this.validateWelcome(msg);if(welcomeError){this._fail(welcomeError);return;}
        if(msg.levelRequired&&(!msg.level||typeof this.applyLevel!=='function'||this.applyLevel(msg.level)!==true)){this._fail('Host level transfer failed validation. Rejoin after the host checks the level file.');return;}
        this._status(`Joined room · ${this.roster.length}/${MAX_PLAYERS} players`);
        this.roomNode.textContent = this.roomCode === 'PUBLIC' ? 'PUBLIC ROOM' : `CODE: ${this.roomCode}`;
        this.applyGameState(msg.game || {}, { initial: true });
        this.players.clear();
        for (const p of this.roster) if (p.id !== this.myId) this.players.set(p.id, { ...p, pose: msg.poses?.[p.id] ? this._cleanPose(msg.poses[p.id]) : null });
        // Hydrate every other avatar from the initial snapshot, including host.
        for (const p of this.roster) if (p.id !== this.myId && msg.poses?.[p.id]) this._upsertAvatar(p.id, p.name, msg.poses[p.id]);
        this._roster(); this.onPlayerJoined({ id: 'host', name: 'Host' });
      } else if (msg.type === 'pose') {
        const p = (this.roster || []).find(x => x.id === msg.id) || { id: msg.id, name: msg.id === 'host' ? 'Host' : 'Player' };
        const next = this._cleanPose(msg.pose); if (!next) return;
        if (msg.id !== this.myId) { const record = this.players.get(msg.id) || { ...p, pose: null }; if (record.pose) record.previousPose = record.pose; record.pose = next; this.players.set(msg.id, record); }
        this._upsertAvatar(msg.id, p.name, next);
      } else if (msg.type === 'player-joined') {
        this.roster = (this.roster || []).filter(p => p.id !== msg.player?.id).concat(msg.player || []);
        if (msg.player?.id && msg.player.id !== this.myId) this.players.set(msg.player.id, { ...msg.player, pose: null });
        this._roster(); this.onPlayerJoined(msg.player);
      } else if (msg.type === 'player-left') {
        this.roster = (this.roster || []).filter(p => p.id !== msg.id); this.players.delete(msg.id); this._removeAvatar(msg.id); this._roster(); this.onPlayerLeft(msg.id);
      } else if (msg.type === 'state') this.applyGameState(msg.state || {}, { initial: false });
      else if (msg.type === 'event') {
        if (msg.state) this.applyGameState(msg.state, { initial: false, event: msg.event });
        if (msg.event) this.onEvent?.(msg.event);
      } else if (msg.type === 'action-result') this._status(msg.accepted ? 'Action accepted' : (msg.reason || 'Action rejected'), !msg.accepted);
    }
    _cleanPose(p) {
      if (!p || typeof p !== 'object') return null;
      const yaw = finite(p.yaw) ? clamp(Number(p.yaw), -100, 100) : 0;
      return { position: vec(p.position), yaw, pitch: finite(p.pitch) ? clamp(Number(p.pitch), -1.6, 1.6) : 0,
        head: p.head ? vec(p.head) : null, hands: Array.isArray(p.hands) ? [p.hands[0] ? vec(p.hands[0]) : null, p.hands[1] ? vec(p.hands[1]) : null] : [null, null], at: Date.now() };
    }
    _upsertAvatar(id, name, pose) {
      if (!pose || !this.THREE || !this.scene) return;
      let avatar = this.avatars.get(id); if (!avatar) { const colors = [0x67f5bc, 0x7ac7ff, 0xffd66b, 0xe3a0ff, 0xff8a8a]; avatar = new Avatar(this.THREE, this.scene, name, colors[this.avatars.size % colors.length]); this.avatars.set(id, avatar); }
      avatar.setTarget(pose);
      const pending = this.pendingAttacks.get(id);
      if (pending) {
        const remaining = pending.until - performance.now();
        if (remaining > 100) avatar.playAttack(pending.position, remaining);
        this.pendingAttacks.delete(id);
      }
      const down = this.pendingKnockdowns.get(id);
      if (down) { avatar.playKnockdown(Math.max(0, down.until - performance.now())); this.pendingKnockdowns.delete(id); }
    }
    playKnockdown(id, duration = 3000) {
      const ms = Math.max(0, Math.min(3000, Number(duration) || 3000)), avatar = this.avatars.get(id);
      if (avatar) avatar.playKnockdown(ms); else this.pendingKnockdowns.set(id, { until: performance.now() + ms });
      return true;
    }
    // Optional cinematic API for the game animator: playAttack(id,
    // { position, duration }). Duration accepts seconds (e.g. 6) or
    // milliseconds (e.g. 6000), matching the game's existing event shapes.
    playAttack(id, payload = {}) {
      const raw = Number(payload.duration);
      const duration = clamp(Number.isFinite(raw) && raw > 0 ? (raw <= 12 ? raw * 1000 : raw) : 2650, 2200, 12000);
      const avatar = this.avatars.get(id);
      if (avatar) avatar.playAttack(payload.position, duration);
      else this.pendingAttacks.set(id, { position: payload.position, until: performance.now() + duration });
      return true;
    }
    update() { for (const avatar of this.avatars.values()) avatar.update(); }
    setLocalPose(pose) {
      const clean = this._cleanPose(pose); if (!clean || !this.isOnline()) return;
      this.localPose = clean; const now = performance.now(); if (now - this.lastPoseAt < POSE_INTERVAL) return; this.lastPoseAt = now;
      if (this.isGuest()) this.guestConn?.open && this.guestConn.send({ v: VERSION, type: 'pose', pose: clean });
      else if (this.isHost()) {
        this._broadcast({ type: 'pose', id: 'host', pose: clean });
      }
    }
    requestAction(action) {
      if (!this.isOnline()) return false;
      if (this.isHost()) { Promise.resolve(this.onAction('host', action)).then(result => { if (result !== false && result?.accepted !== false) this._broadcast({ type: 'event', event: result?.event || { kind: 'action', action }, state: result?.state || this._snapshot() }); }); return true; }
      if (!this.guestConn?.open) return false;
      this.guestConn.send({ v: VERSION, type: 'action', action, actionId: `${Date.now()}-${Math.random().toString(36).slice(2,7)}` }); return true;
    }
    hostBroadcast(event, state = this._snapshot()) { if (!this.isHost()) return false; this._broadcast({ type: 'event', event, state }); return true; }
    publishState(state = this._snapshot()) { if (!this.isHost()) return false; this._broadcast({ type: 'state', state }); return true; }
    _beginStateHeartbeat() { clearInterval(this.stateTimer); this.stateTimer = setInterval(() => { if (this.isHost()) this.publishState(); }, 120); }
    _broadcast(msg, except) { for (const [id, conn] of this.connections) if (id !== except && conn.open) { try { conn.send({ v: VERSION, ...msg }); } catch (_) {} } }
    _notifyJoined(id, name) { this.onPlayerJoined({ id, name }); }
    _removePlayer(id, why) {
      if (!this.players.has(id)) return; this.connections.delete(id); this.players.delete(id); this._removeAvatar(id);
      this._broadcast({ type: 'player-left', id, reason: why }); this._roster(); this.onPlayerLeft(id);
      if (this.isHost()) this._status(`Hosting · ${this.connections.size + 1}/${MAX_PLAYERS} players`);
    }
    _removeAvatar(id) { const a = this.avatars.get(id); if (a) a.dispose(); this.avatars.delete(id); }
    _roster() {
      const node = this.ui?.querySelector('#mp-roster'); if (!node) return;
      const entries = this.isHost() ? [{ name: `${this.localName} (host)` }, ...this.players.values()] : (this.roster || []);
      node.innerHTML = entries.length ? `<p>PLAYERS (${entries.length}/${MAX_PLAYERS}): ${entries.map(p => safeText(p.name)).join(' · ')}</p>` : '';
    }
    _peerError(err) {
      const type = err?.type || '', message = err?.message || String(err || 'Network error');
      if (type === 'unavailable-id') this._fail('That room is already hosted. For a private room, try hosting again to get another code.');
      else if (type === 'peer-unavailable') this._fail('Room not found or host is offline. Check the code and try again.');
      else if (type === 'network' || type === 'server-error') this._status(`Signalling service error: ${message}`, true);
      else this._status(`Network error: ${message}`, true);
    }
    _fail(message) { this.destroy(false); this._status(message + ' · Offline', true); this.roomNode && (this.roomNode.textContent = ''); }
    _hostEnded(message) { this._status(`${message}. Host migration is not supported.`, true); this.destroy(false); }
    destroy(updateUI = true) {
      if (this.closed && !this.peer) return;
      this.closed = true; clearInterval(this.stateTimer); this.stateTimer = 0;
      if (this.isGuest() && this.guestConn?.open) { try { this.guestConn.send({ v: VERSION, type: 'leave' }); } catch (_) {} }
      for (const a of this.avatars.values()) a.dispose(); this.avatars.clear(); this.pendingAttacks.clear(); this.pendingKnockdowns.clear();
      for (const c of this.connections.values()) try { c.close(); } catch (_) {}
      this.connections.clear(); this.players.clear(); this.guestConn = null; this.roster = [];
      if (this.peer) { try { this.peer.destroy(); } catch (_) {} this.peer = null; }
      this.role = 'offline'; this.roomKind = ''; this.roomCode = '';
      if (updateUI && this.statusNode) this._status('Offline');
      if (this.roomNode) this.roomNode.textContent = '';
      if (this.ui?.querySelector('#mp-roster')) this.ui.querySelector('#mp-roster').textContent = '';
    }
  }
  window.AirlockMultiplayer = AirlockMultiplayer;
})();
