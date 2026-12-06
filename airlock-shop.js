/* Airlock atom pickups + persistent local token shop.
 * No external assets or module imports; pass the game's THREE namespace.
 */
export const AIRLOCK_PICKUP_CELLS = [[3,2],[6,6],[12,3],[15,6],[2,13],[12,13],[22,14]];
export const AIRLOCK_SHOP_ITEMS = Object.freeze([
  Object.freeze({id:'sprint-coil',name:'Sprint Coil',price:20,description:'+18% movement speed (permanent).',kind:'upgrade'}),
  Object.freeze({id:'beacon-lens',name:'Beacon Lens',price:15,description:'Adds a mint light around your view.',kind:'upgrade'}),
  Object.freeze({id:'atom-companion',name:'Atom Companion',price:30,description:'A tiny orbiting atom follows your view.',kind:'cosmetic'}),
  Object.freeze({id:'reset-gun',name:'Return Gun',price:30,description:'One shot: send one monster back to its starting point. Each purchase adds one shot.',kind:'consumable'})
]);
const ITEM_IDS = new Set(AIRLOCK_SHOP_ITEMS.map(x=>x.id));
const MAX_BALANCE = 1_000_000;
// A dev-code activation funds two full shop baskets. Consumables count as one
// item in each basket; repeatable purchases can therefore be made twice.
const DEV_CODE_GRANT = AIRLOCK_SHOP_ITEMS.reduce((total,item)=>total+item.price,0)*2;
const DEV_ACTIVATION_COUNT_KEY = '__airlockDevCodeActivationCount';
const DEV_ACTIVATIONS_HANDLED_KEY = '__airlockShopDevActivationsHandled';
const DEV_ACTIVATION_EVENT = 'airlock-dev-code-activated';

export function sanitizeWalletState(input, validPickupIds = []) {
  const validPickups = new Set(validPickupIds);
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const balance = Number.isFinite(src.balance) ? Math.max(0, Math.min(MAX_BALANCE, Math.floor(src.balance))) : 0;
  const owned = Array.isArray(src.owned) ? [...new Set(src.owned.filter(x => typeof x === 'string' && ITEM_IDS.has(x) && x !== 'reset-gun'))] : [];
  const collected = Array.isArray(src.collected) ? [...new Set(src.collected.filter(x => typeof x === 'string' && validPickups.has(x)))] : [];
  const gunCharges = Number.isFinite(src.gunCharges) ? Math.max(0, Math.min(999, Math.floor(src.gunCharges))) : 0;
  return {version:1,balance,owned,collected,gunCharges};
}
export function purchaseFromWallet(state, itemId) {
  const item = AIRLOCK_SHOP_ITEMS.find(x => x.id === itemId), repeatable=item?.kind==='consumable';
  if (!item || (!repeatable && state.owned.includes(item.id)) || state.balance < item.price) return {ok:false,state,reason:!item?'unknown':(!repeatable && state.owned.includes(item.id))?'owned':'funds'};
  const next={...state,balance:state.balance-item.price};
  if(repeatable)next.gunCharges=Math.min(999,(Number(state.gunCharges)||0)+1);else next.owned=[...state.owned,item.id];
  return {ok:true,state:next,item};
}
export function positionsFromCells(cells, {THREE,cellSize=3.2,width=25,height=21}={}) {
  if (!THREE?.Vector3) throw new TypeError('positionsFromCells requires THREE.Vector3');
  return cells.map(([c,r]) => new THREE.Vector3((c-(width-1)/2)*cellSize,0,(r-(height-1)/2)*cellSize));
}

export function createAirlockShop({
  THREE, scene, camera, player, renderer=null, pickupPositions=null, pickupCells=AIRLOCK_PICKUP_CELLS,
  cellSize=3.2, gridWidth=25, gridHeight=21, isWalkable=null, pickupReward=10,
  storage=undefined, storageKey='last-airlock-shop-v1', collectRadius=1.25,
  canCollect=()=>true, fireGun=()=>false, canFire=()=>true
}={}) {
  if (!THREE || !scene || !camera || !player?.pos) throw new TypeError('createAirlockShop needs THREE, scene, camera, and player.pos');
  const positions = pickupPositions || positionsFromCells(pickupCells,{THREE,cellSize,width:gridWidth,height:gridHeight});
  if (!Array.isArray(positions) || !positions.length) throw new TypeError('Provide at least one pickup position');
  const pickups = [], pickupIds = positions.map((_,i)=>`atom-${String(i+1).padStart(2,'0')}`);
  let candidateStorage=storage;
  if(candidateStorage===undefined){try{candidateStorage=globalThis.localStorage;}catch{candidateStorage=null;}}
  const safeStorage = candidateStorage && typeof candidateStorage.getItem==='function' && typeof candidateStorage.setItem==='function' ? candidateStorage : null;
  const readStored=()=>{try{return safeStorage?.getItem(storageKey) ?? null;}catch{return null;}};
  let persistenceWorks=!!safeStorage;
  const writeStored=value=>{if(!safeStorage){persistenceWorks=false;return false;}try{safeStorage.setItem(storageKey,JSON.stringify(value));persistenceWorks=true;return true;}catch{persistenceWorks=false;return false;}};
  let parsed=null; try { const raw=readStored(); if(raw) parsed=JSON.parse(raw); } catch { parsed=null; }
  let state=sanitizeWalletState(parsed,pickupIds),disposed=false,open=false,lastNotice='';
  const events=new Map();
  const emit=(name,payload)=>{for(const fn of events.get(name)||[])try{fn(payload);}catch(err){console.warn('airlock shop listener failed',err);}};
  const save=()=>writeStored(state);
  const owns=id=>state.owned.includes(id);
  function applyPendingDevGrants(){
    const count=Number(globalThis[DEV_ACTIVATION_COUNT_KEY]);
    const handled=Number(globalThis[DEV_ACTIVATIONS_HANDLED_KEY])||0;
    if(!Number.isSafeInteger(count)||count<=handled)return false;
    const activations=count-handled,previous=state.balance;
    state.balance=Math.min(MAX_BALANCE,state.balance+DEV_CODE_GRANT*activations);
    globalThis[DEV_ACTIVATIONS_HANDLED_KEY]=count;
    const granted=state.balance-previous;
    save();lastNotice=`Developer tokens added: ${granted}.`;refresh();
    emit('dev-grant',{tokens:granted,activations,balance:state.balance});
    return true;
  }
  const onDevActivation=()=>applyPendingDevGrants();

  const atomMat=new THREE.MeshStandardMaterial({color:0x8affd2,emissive:0x19a877,emissiveIntensity:2.7,metalness:.12,roughness:.25});
  const ringMat=new THREE.MeshStandardMaterial({color:0x7dffd0,emissive:0x11a873,emissiveIntensity:2.4,transparent:true,opacity:.95,metalness:.12,roughness:.28});
  const octGeo=new THREE.OctahedronGeometry(.20,1), ringGeo=new THREE.TorusGeometry(.34,.018,7,36);
  positions.forEach((p,i)=>{
    if(!p || !Number.isFinite(p.x) || !Number.isFinite(p.z)) return;
    const ground=new THREE.Vector3(p.x,0,p.z);
    if(typeof isWalkable==='function' && !isWalkable(ground)) return;
    const id=pickupIds[i], group=new THREE.Group(); group.name=`airlock-${id}`; group.position.set(p.x,.92,p.z); group.userData.pickupId=id;
    const core=new THREE.Mesh(octGeo,atomMat); group.add(core);
    for(let n=0;n<3;n++){const ring=new THREE.Mesh(ringGeo,ringMat);ring.rotation.set(n*.91+.2,n*1.17+.45,n*.63);ring.scale.set(1+n*.10,1+n*.10,1);group.add(ring);}
    const glow=new THREE.PointLight(0x54ffc0,1.5,4.5,1.8);group.add(glow);scene.add(group);
    pickups.push({id,group,phase:i*1.71,active:!state.collected.includes(id)});
    group.visible=!state.collected.includes(id);
  });
  const liveIds=new Set(pickups.map(p=>p.id));
  state=sanitizeWalletState(state,[...liveIds]); save();

  // Independent close-range in-world atom UI for XR. The DOM shop below serves desktop/mobile.
  const xrCanvas=document.createElement('canvas');xrCanvas.width=1024;xrCanvas.height=512;
  const ctx=xrCanvas.getContext('2d'),texture=new THREE.CanvasTexture(xrCanvas);
  texture.colorSpace=THREE.SRGBColorSpace;
  const xrPanel=new THREE.Mesh(new THREE.PlaneGeometry(1.15,.575),new THREE.MeshBasicMaterial({map:texture,transparent:true,depthTest:false}));
  xrPanel.position.set(.40,.04,-1.28);xrPanel.scale.setScalar(.65);xrPanel.renderOrder=30;camera.add(xrPanel);
  const xrRay=new THREE.Raycaster();
  function drawXR(){
    ctx.clearRect(0,0,1024,512);ctx.fillStyle='rgba(4,14,17,.96)';ctx.fillRect(0,0,1024,512);
    ctx.strokeStyle='rgba(138,255,210,.75)';ctx.lineWidth=4;ctx.strokeRect(4,4,1016,504);
    ctx.fillStyle='#8affd2';ctx.font='bold 38px system-ui';ctx.fillText(open?'ATOM TOKEN SHOP':'ATOM SHOP',34,53);
    ctx.fillStyle='#e6f5f0';ctx.font='bold 28px system-ui';ctx.fillText(`TOKENS  ${state.balance}`,34,104);
    if(!open){ctx.fillStyle='#9fb6b4';ctx.font='24px system-ui';ctx.fillText('Aim here + press trigger to open',34,172);ctx.fillStyle='#76ffd0';ctx.fillRect(32,365,960,100);ctx.fillStyle='#03100d';ctx.font='bold 30px system-ui';ctx.fillText('OPEN SHOP',390,425);}
    else {ctx.fillStyle='#9fb6b4';ctx.font='21px system-ui';ctx.fillText('Aim at an item and press trigger to buy',34,140);
      AIRLOCK_SHOP_ITEMS.forEach((item,i)=>{const y=151+i*78;ctx.fillStyle='rgba(21,42,39,.94)';ctx.fillRect(24,y,976,78);ctx.fillStyle='#e6f5f0';ctx.font='bold 24px system-ui';ctx.fillText(item.name,43,y+30);ctx.fillStyle='#9fb6b4';ctx.font='17px system-ui';ctx.fillText(item.kind==='consumable'?`One shot · loaded ${state.gunCharges}`:item.description,43,y+59);const priceLabel=item.kind==='consumable'&&!canFire()?'HOST ONLY':owns(item.id)?'OWNED':`${item.price} TOKENS`;ctx.fillStyle=priceLabel==='HOST ONLY'?'#ffb95e':owns(item.id)?'#76ffd0':state.balance>=item.price?'#8affd2':'#ffb95e';ctx.font='bold 22px system-ui';ctx.textAlign='right';ctx.fillText(priceLabel,975,y+47);ctx.textAlign='left';});
      ctx.fillStyle='#ffb6c0';ctx.fillRect(888,15,105,48);ctx.fillStyle='#23070c';ctx.font='bold 20px system-ui';ctx.fillText('CLOSE',908,47);
    }
    if(lastNotice){ctx.fillStyle='#b7ffdf';ctx.font='bold 20px system-ui';ctx.fillText(lastNotice,34,490);}
    texture.needsUpdate=true;
  }
  function renderXR(){xrPanel.visible=!!renderer?.xr?.isPresenting;}

  // Small scene effects tied to purchases.
  const beacon=new THREE.PointLight(0x65ffd0,1.55,8,1.6);beacon.position.set(0,0,0);camera.add(beacon);beacon.visible=owns('beacon-lens');
  const companion=new THREE.Group();companion.position.set(.39,-.20,-.82);companion.scale.setScalar(.40);camera.add(companion);
  const companionCore=new THREE.Mesh(new THREE.OctahedronGeometry(.19,1),atomMat);companion.add(companionCore);
  const companionRings=[];for(let i=0;i<3;i++){const ring=new THREE.Mesh(ringGeo,ringMat);ring.rotation.set(i*.91+.2,i*1.17+.45,i*.63);companion.add(ring);companionRings.push(ring);}companion.visible=owns('atom-companion');

  const style=document.createElement('style');style.textContent=`
    .airlock-shop-launch{position:fixed;z-index:12;top:82px;left:18px;pointer-events:auto;border:1px solid #75ffd099;border-radius:9px;background:#06110ff0;color:#9affda;padding:9px 13px;font:700 12px/1.2 system-ui,sans-serif;letter-spacing:.08em;box-shadow:0 0 18px #46ffc022;cursor:pointer}
    .airlock-shop-panel{position:fixed;z-index:13;top:125px;left:18px;width:min(390px,calc(100vw - 36px));max-height:72vh;overflow:auto;pointer-events:auto;border:1px solid #8affd288;border-radius:12px;background:linear-gradient(145deg,#071411f5,#081014f5);color:#e6f5f0;padding:14px;box-shadow:0 14px 45px #000b;font:13px/1.4 system-ui,sans-serif}
    .airlock-shop-panel[hidden]{display:none}.airlock-shop-panel h2{margin:0;color:#8affd2;font-size:16px;letter-spacing:.12em}.airlock-shop-panel .ash-top{display:flex;justify-content:space-between;align-items:center;margin-bottom:8px}.airlock-shop-panel .ash-balance{font-weight:800;color:#d9fff0;margin:8px 0 12px}.airlock-shop-panel .ash-row{display:flex;gap:10px;align-items:center;justify-content:space-between;border-top:1px solid #ffffff20;padding:10px 0}.airlock-shop-panel .ash-row strong{display:block;color:#eafff8}.airlock-shop-panel .ash-row small{display:block;color:#a7beb8;margin-top:3px}.airlock-shop-panel button{border:1px solid #8affd288;border-radius:6px;background:#13332c;color:#9affda;padding:8px 10px;font:700 11px system-ui,sans-serif;cursor:pointer;white-space:nowrap}.airlock-shop-panel button:disabled{opacity:.48;cursor:not-allowed}.airlock-shop-panel .ash-close{padding:5px 9px}
    .airlock-fire{position:fixed;z-index:11;right:22px;bottom:122px;min-width:88px;min-height:58px;border:2px solid #ffb95e;border-radius:14px;background:#26170eeF;color:#ffe4ba;font:900 13px/1.2 system-ui,sans-serif;letter-spacing:.12em;box-shadow:0 0 22px #ffb95e33;pointer-events:auto;touch-action:manipulation;cursor:pointer}.airlock-fire:disabled{opacity:.58;cursor:not-allowed}.airlock-fire b{display:block;color:#fff;font-size:10px;margin-top:3px;letter-spacing:.05em}
    @media(max-width:650px){.airlock-shop-launch{top:78px;left:10px;padding:8px 10px}.airlock-shop-panel{top:118px;left:10px;width:min(360px,calc(100vw - 20px));max-height:60vh}.airlock-shop-panel .ash-row{gap:6px}.airlock-shop-panel .ash-row button{padding:7px 8px}.airlock-fire{right:112px;bottom:36px;min-width:70px;min-height:70px;border-radius:50%;font-size:12px}}
  `;document.head.append(style);
  const launch=document.createElement('button');launch.type='button';launch.className='airlock-shop-launch';launch.textContent='ATOM SHOP  ·  TOKENS';launch.setAttribute('aria-expanded','false');launch.setAttribute('aria-controls','airlock-shop-panel');
  const panel=document.createElement('section');panel.className='airlock-shop-panel';panel.id='airlock-shop-panel';panel.hidden=true;panel.setAttribute('aria-label','Atom token shop');
  const fireButton=document.createElement('button');fireButton.type='button';fireButton.className='airlock-fire';fireButton.setAttribute('aria-label','Fire Return Gun');document.body.append(launch,panel,fireButton);
  function syncFireButton(){const permitted=!!canFire();fireButton.disabled=!state.gunCharges||!permitted;fireButton.textContent=!permitted?'HOST ONLY':state.gunCharges?`FIRE · ${state.gunCharges}`:'NO AMMO';fireButton.setAttribute('aria-label',!permitted?'Return Gun disabled for guests':state.gunCharges?`Fire Return Gun, ${state.gunCharges} shot${state.gunCharges===1?'':'s'} loaded`:'Return Gun empty');}
  function fireShot(origin=null,direction=null){if(!state.gunCharges){lastNotice='No shot loaded. Buy another Return Gun.';refresh();return false;}if(!canFire()){lastNotice='Guests cannot fire: host authority keeps monsters in sync.';refresh();return false;}const result=fireGun(origin,direction);if(!result){lastNotice='Miss — shot saved. Aim at a monster with a clear line.';refresh();return false;}state.gunCharges--;save();lastNotice='Monster sent back to its starting point.';refresh();emit('fire',{charges:state.gunCharges,result});return true;}
  function refresh(){
    launch.textContent=`ATOM SHOP · ${state.balance} TOKENS`;launch.setAttribute('aria-expanded',String(open));panel.hidden=!open;syncFireButton();
    panel.replaceChildren();const top=document.createElement('div');top.className='ash-top';const title=document.createElement('h2');title.textContent='ATOM TOKEN SHOP';const close=document.createElement('button');close.type='button';close.className='ash-close';close.textContent='CLOSE';close.setAttribute('aria-label','Close shop');close.addEventListener('click',()=>setOpen(false));top.append(title,close);panel.append(top);
    const bal=document.createElement('div');bal.className='ash-balance';bal.textContent=`Balance: ${state.balance} tokens  ·  Pickups are worth ${Math.max(0,Math.floor(pickupReward))} each`;panel.append(bal);
    for(const item of AIRLOCK_SHOP_ITEMS){const row=document.createElement('div');row.className='ash-row';const info=document.createElement('div'),name=document.createElement('strong'),desc=document.createElement('small');name.textContent=item.name;desc.textContent=item.kind==='consumable'?`${item.description} Loaded: ${state.gunCharges}.` :item.description;info.append(name,desc);const buy=document.createElement('button');buy.type='button';const repeatable=item.kind==='consumable',owned=owns(item.id),permitted=!repeatable||!!canFire();buy.textContent=repeatable&&!permitted?'HOST ONLY':repeatable?`BUY · ${item.price}`:owned?'OWNED':`BUY · ${item.price}`;buy.disabled=(!repeatable&&owned)||state.balance<item.price||!permitted;buy.setAttribute('aria-label',`Buy ${item.name} for ${item.price} tokens`);buy.addEventListener('click',()=>purchase(item.id));row.append(info,buy);panel.append(row);}
    const note=document.createElement('small');note.style.cssText='display:block;color:#8ea6a2;margin-top:8px';note.textContent='Earn tokens by walking close to the glowing green atom pickups.';panel.append(note);drawXR();
  }
  function setOpen(value){open=!!value;if(open&&document.pointerLockElement)document.exitPointerLock?.();xrPanel.position.set(open?0:.40,.04,open?-1.22:-1.28);xrPanel.scale.setScalar(open?1:.65);refresh();}
  function purchase(id){const item=AIRLOCK_SHOP_ITEMS.find(x=>x.id===id);if(item?.kind==='consumable'&&!canFire()){lastNotice='Return Gun is host-only in multiplayer; no tokens spent.';refresh();return false;}const result=purchaseFromWallet(state,id);if(!result.ok){lastNotice=result.reason==='funds'?'Not enough tokens.':result.reason==='owned'?'Already owned.':'Item unavailable.';refresh();return false;}state=result.state;save();lastNotice=`Bought ${result.item.name}.`;beacon.visible=owns('beacon-lens');companion.visible=owns('atom-companion');refresh();emit('purchase',{item:result.item,balance:state.balance});return true;}
  launch.addEventListener('click',()=>setOpen(!open));fireButton.addEventListener('click',()=>fireShot());
  const onKey=e=>{if(e.code==='KeyT'&&!e.repeat){setOpen(!open);return;}if(e.code==='KeyF'&&!e.repeat&&!open&&!e.target?.matches?.('input,textarea,button,[contenteditable="true"]'))fireShot();};addEventListener('keydown',onKey);
  function handleXRSelect(controller){
    if(!controller || !renderer?.xr?.isPresenting)return false;
    controller.updateMatrixWorld?.(true);const origin=new THREE.Vector3(),direction=new THREE.Vector3();controller.getWorldPosition(origin);controller.getWorldDirection(direction);direction.negate();xrRay.set(origin,direction.normalize());
    const hit=xrRay.intersectObject(xrPanel,false)[0];if(!hit?.uv)return false;
    const x=hit.uv.x*1024,y=(1-hit.uv.y)*512;
    if(!open){if(y>=350&&y<=480){setOpen(true);return true;}return true;}
    if(x>=870&&y<=75){setOpen(false);return true;}
    const idx=Math.floor((y-151)/78);if(idx>=0&&idx<AIRLOCK_SHOP_ITEMS.length){purchase(AIRLOCK_SHOP_ITEMS[idx].id);return true;}
    return true;
  }
  function handleXRFire(controller){if(!controller||!renderer?.xr?.isPresenting||!state.gunCharges)return false;controller.updateMatrixWorld?.(true);const origin=new THREE.Vector3(),direction=new THREE.Vector3();controller.getWorldPosition(origin);controller.getWorldDirection(direction);direction.negate();fireShot(origin,direction.normalize());return true;}
  function update(dt=0){if(disposed)return;syncFireButton();const time=performance.now()/1000;for(const p of pickups){if(p.active){p.group.rotation.y+=dt*.62;p.group.position.y=.92+Math.sin(time*2.1+p.phase)*.085;if(typeof canCollect==='function'&&!canCollect())continue;const dx=player.pos.x-p.group.position.x,dz=player.pos.z-p.group.position.z;if(dx*dx+dz*dz<=collectRadius*collectRadius){p.active=false;p.group.visible=false;state.collected.push(p.id);const reward=Math.max(0,Math.min(10000,Math.floor(Number(pickupReward)||0)));state.balance=Math.min(MAX_BALANCE,state.balance+reward);save();lastNotice=`+${reward} TOKENS`;refresh();emit('collect',{id:p.id,reward,balance:state.balance,position:{x:p.group.position.x,y:0,z:p.group.position.z}});}}}
    if(companion.visible){companion.rotation.y+=dt*.75;companion.position.y=-.2+Math.sin(time*1.7)*.035;}
    renderXR();
  }
  function dispose(){if(disposed)return;disposed=true;launch.remove();panel.remove();fireButton.remove();style.remove();removeEventListener('keydown',onKey);globalThis.removeEventListener?.(DEV_ACTIVATION_EVENT,onDevActivation);camera.remove(xrPanel,beacon,companion);scene.remove(...pickups.map(p=>p.group));for(const p of pickups)p.group.traverse(o=>{o.geometry?.dispose?.();});octGeo.dispose();ringGeo.dispose();atomMat.dispose();ringMat.dispose();xrPanel.geometry.dispose();xrPanel.material.dispose();texture.dispose();companionCore.geometry.dispose();companion.traverse(o=>{if(o.geometry&&o!==companionCore)o.geometry.dispose();});beacon.dispose?.();}
  globalThis.addEventListener?.(DEV_ACTIVATION_EVENT,onDevActivation);
  refresh();
  applyPendingDevGrants();
  return {
    update,handleXRSelect,handleXRFire,fire:fireShot,open:()=>setOpen(true),close:()=>setOpen(false),toggle:()=>setOpen(!open),purchase,
    owns,getSpeedMultiplier:()=>owns('sprint-coil')?1.18:1,
    get balance(){return state.balance;},get charges(){return state.gunCharges;},get collected(){return [...state.collected];},get owned(){return [...state.owned];},get pickups(){return pickups.map(p=>({id:p.id,position:p.group.position.clone(),active:p.active}));},
    on(name,fn){if(typeof fn!=='function')return()=>{};const set=events.get(name)||new Set();set.add(fn);events.set(name,set);return()=>set.delete(fn);},
    dispose,storageSaved:()=>persistenceWorks
  };
}
