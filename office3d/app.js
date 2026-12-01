/* Office 3D · Token Annihilator — isometric cutaway bot office (Three.js r128 UMD) */
(function () {
  "use strict";

  /* ---------- helpers ---------- */
  function esc(s){ return String(s==null?"":s).replace(/[&<>"']/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];}); }
  function hhmm(ts){ var d=new Date((ts||Date.now())); return String(d.getHours()).padStart(2,"0")+":"+String(d.getMinutes()).padStart(2,"0"); }
  function ago(ts){ if(!ts) return ""; var ms=(Number(ts)<1e12)?Number(ts)*1000:Number(ts); var s=Math.max(0,Math.floor((Date.now()-ms)/1000)); if(s<60) return s? (s+"s ago"):"just now"; if(s<3600) return Math.floor(s/60)+"m ago"; if(s<86400) return Math.floor(s/3600)+"h ago"; return Math.floor(s/86400)+"d ago"; }
  function clamp(v,a,b){ return v<a?a:(v>b?b:v); }

  /* ---------- roster / config ---------- */
  // Every storey is the same height. Floor 1 sits on BASE_Y, floor 4 on
  // BASE_Y + 3*STOREY; the roof caps BASE_Y + 4*STOREY.
  var BASE_Y = 0.20;                 // slab top at 0.20, clears perimeter plinth (top ~0.11)
  var STOREY = 4.5;
  var BUILDING_H = BASE_Y + 4 * STOREY;   // ~18.14
  var FLOOR_NAMES = { 1:"Ops", 2:"QA & Evals", 3:"Design & Art", 4:"Leadership" };
  var FLOORS = [4,3,2,1].map(function(n){
    return { n:n, name:FLOOR_NAMES[n], y:BASE_Y + (n-1)*STOREY };
  });
  var FLOOR_Y = {}; FLOORS.forEach(function(f){ FLOOR_Y[f.n]=f.y; });
  var FLOOR_CEIL = {};
  FLOORS.forEach(function(f){ FLOOR_CEIL[f.n] = f.y + STOREY; });

  // Elevator shaft lives at the back-right of every floor.
  // Clear circulation: center aisle (x≈-0.2) + elev corridor (x≥4.9).
  var ELEV_X = 5.9, ELEV_Z = -3.2, ELEV_DOOR_Z = -2.15;
  var AISLE_X = -0.2;
  // Desk grids (lower floors): 2 cols × 2 rows with ~1 desk-width aisle between.
  // Desk width 1.55 → centers 2.95 apart leaves ~1.4 aisle clearance.
  var DESKS_X = [0.90, 3.85];
  var DESKS_Z = [2.70, 0.55];
  var DESK_W = 1.55;
  // F4 private offices — far (west) end, away from elevator.
  // Desk rot so the occupant faces the guest chair / door.
  var PM_DESK  = { x:-4.90, z:-3.45, rot: 0 };            // faces +Z (into room)
  var CEO_DESK = { x:-4.90, z: 3.25, rot: Math.PI };      // faces -Z (into room)
  var SUITE_SPOT = {
    pm:     { x:-4.90, z:-2.40 },
    ceo:    { x:-4.90, z: 2.20 },
    lounge: { x: 4.40, z: 0.35 }
  };
  var LOUNGE_SEATS = [
    // F4 elev-lounge couch (rot π/2) — face −X into lobby
    {x:3.15,z:-0.25,sit:1,face:-Math.PI/2},{x:3.15,z:0.75,sit:1,face:-Math.PI/2},
    // lounge chairs — face −X toward couch
    {x:5.45,z:-0.55,sit:1,face:-Math.PI/2},{x:5.45,z:1.25,sit:1,face:-Math.PI/2}
  ];
  // Furniture AABB registry for overlap checks (same-floor only).
  var furnitureBoxes = [];
  var furnitureCollisions = [];

  var ROSTER = [
    { name:"Veil PM",      floor:4, color:"#6A1FE8", shape:"sphere",   glb:"veil-pm" },
    { name:"Token CEO",    floor:4, color:"#1A55FF", shape:"cube",     glb:"token-ceo" },
    { name:"Zonk Bot",     floor:3, color:"#FF7A00", shape:"cloud",    glb:"zonk-bot" },
    { name:"Veil Assets",  floor:3, color:"#FFC200", shape:"flower",   glb:"veil-assets" },
    { name:"Veil Triage",  floor:2, color:"#12C4C0", shape:"triangle", glb:"veil-triage" },
    { name:"Model Evals",  floor:2, color:"#1084FE", shape:"sparkle",  glb:"model-evals" },
    { name:"Veil Eng",     floor:2, color:"#8E949C", shape:"house",    glb:"veil-eng" },
    { name:"dr eggbot",    floor:1, color:"#F4F2EE", shape:"egg",      glb:"dr-eggbot" }
  ];
  var ROSTER_BY_NAME = {}; ROSTER.forEach(function(r){ ROSTER_BY_NAME[r.name]=r; });

  var STATUS_COLOR = { working:"#37d67a", waiting_user:"#ffab4a", error:"#ff5b6e", done:"#9aa3af", idle:"#9aa3af" };
  function statusClass(s){ return (s==="working"||s==="waiting_user"||s==="error"||s==="done")?s:"idle"; }

  /* ---------- state ---------- */
  var bots = {};                 // name -> {name,id,ts,bot,status,step,color,shape,floor,visit}
  var selectedFloor = 4;
  var events = [];               // activity feed
  var floorGroups = {};          // n -> THREE.Group (slab + furniture + shell slice)
  var roofGroup = null;          // roof is only shown on the top floor
  var desiredTarget = null;      // {x,y,z} smooth pan of OrbitControls target on floor select
  var _zoomNdc = null;             // last pointer NDC for zoom-to-floor-plane
  var _zoomHit = null;             // world hit on selected floor plane before wheel zoom
  // Keyboard camera: WASD/arrows pan, Q/E yaw, R/F floors. Velocities in XZ units/sec.
  var keyState = Object.create(null);
  var camVelX = 0, camVelZ = 0, camYawVel = 0;
  var CAM_ACCEL = 28;
  var CAM_DAMP = 8.5;
  var CAM_MAX_SPEED = 14;
  var CAM_YAW_ACCEL = 2.8;
  var CAM_YAW_DAMP = 7.0;
  var CAM_YAW_MAX = 1.6;
  var CAM_BOUNDS = { x: 7.2, z: 5.4 }; // ~exec slab half-extents
  var eastWalls = {};              // floor n -> {p, h, meshes} east-wall slide-out state
  function observedFloor(){
    if(focusedBot && bots[focusedBot]) return effectiveFloor(bots[focusedBot]);
    return selectedFloor || 0;
  }
  function updateEastWalls(dt){
    var obs = observedFloor();
    Object.keys(eastWalls).forEach(function(k){
      var e = eastWalls[k], tgt = (parseInt(k,10)===obs) ? 1 : 0;
      if(e.p === tgt) return;
      var step = dt / 0.4;
      e.p = tgt > e.p ? Math.min(1, e.p + step) : Math.max(0, e.p - step);
      var q = e.p * e.p * (3 - 2*e.p);
      e.meshes.forEach(function(m){
        m.position.y = m.userData.eastBaseY - q * e.h;
        m.position.x; m.material.opacity = m.userData.eastBaseOp * (1 - q);
        m.material.depthWrite = q < 0.5;
        m.visible = q < 0.999;
      });
    });
  }
  var focusedBot = null;           // name string — OrbitControls follow target
  var focusEase = 1;               // 0=just focused (smooth), 1=hard track
  var focusRing = null;            // THREE.Mesh highlight under focused bot
  var focusPitchVel = 0;
  var elevator = { platform:null, rider:null, lastY:BASE_Y };
  var VISIT_RIDE_TIME = 3.0;     // seconds per elevator ride
  var VISIT_LINGER = 2.0;        // seconds in the leadership suite/lounge

  /* ---------- three setup ---------- */
  var stage = document.getElementById("stage");
  var renderer, scene, camera, controls, clock;
  var botObjs = {};              // name -> {group, labelEl, shapeGroup, mats:[], baseY, floor}
  var anim = [];                 // animated objects

  function initThree(){
    renderer = new THREE.WebGLRenderer({ antialias:true, powerPreference:"high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio||1, 2));
    renderer.setSize(stage.clientWidth, stage.clientHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    if("outputEncoding" in renderer) renderer.outputEncoding = THREE.sRGBEncoding;
    if("physicallyCorrectLights" in renderer) renderer.physicallyCorrectLights = true;
    stage.insertBefore(renderer.domElement, stage.firstChild);

    scene = new THREE.Scene();
    scene.background = new THREE.Color(0xe8dfd2);
    scene.fog = new THREE.Fog(0xe8dfd2, 48, 96);

    var aspect = stage.clientWidth / Math.max(1, stage.clientHeight);
    var frustum = 11;
    camera = new THREE.OrthographicCamera(-frustum*aspect, frustum*aspect, frustum, -frustum, 0.1, 200);
    // classic isometric: look from (1,1,1) direction
    var dist = 40;
    camera.position.set(dist, dist * 0.82, dist);
    camera.zoom = 1;
    camera.updateProjectionMatrix();

    controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.target.set(0, BUILDING_H*0.5, 0);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.enablePan = true;
    controls.minZoom = 0.45;
    controls.maxZoom = 2.6;
    controls.minPolarAngle = 0.35;
    controls.maxPolarAngle = Math.PI * 0.48;
    controls.update();

    // Zoom (wheel) keeps the point under the cursor fixed on the selected floor
    // plane so dolly feels aimed at that floor, not the old building center.
    (function installFloorZoom(){
      var plane = new THREE.Plane();
      var ray = new THREE.Raycaster();
      var ndc = new THREE.Vector2();
      var hitBefore = new THREE.Vector3();
      var hitAfter = new THREE.Vector3();
      var up = new THREE.Vector3(0, 1, 0);
      function planeY(){
        if(selectedFloor === 0) return BUILDING_H * 0.5;
        var fy = FLOOR_Y[selectedFloor];
        return (fy == null ? BASE_Y : fy) + 1.2;
      }
      function setNdc(e){
        var r = renderer.domElement.getBoundingClientRect();
        var w = Math.max(1, r.width), h = Math.max(1, r.height);
        ndc.x = ((e.clientX - r.left) / w) * 2 - 1;
        ndc.y = -((e.clientY - r.top) / h) * 2 + 1;
      }
      renderer.domElement.addEventListener("wheel", function(e){
        setNdc(e);
        plane.setFromNormalAndCoplanarPoint(up, new THREE.Vector3(0, planeY(), 0));
        ray.setFromCamera(ndc, camera);
        _zoomHit = ray.ray.intersectPlane(plane, hitBefore) ? hitBefore.clone() : null;
        _zoomNdc = ndc.clone();
      }, true);
      renderer.domElement.addEventListener("wheel", function(){
        if(!_zoomHit || !_zoomNdc) return;
        var saved = _zoomHit.clone();
        var savedNdc = _zoomNdc.clone();
        requestAnimationFrame(function(){
          plane.setFromNormalAndCoplanarPoint(up, new THREE.Vector3(0, planeY(), 0));
          ray.setFromCamera(savedNdc, camera);
          if(!ray.ray.intersectPlane(plane, hitAfter)) return;
          var dx = saved.x - hitAfter.x;
          var dz = saved.z - hitAfter.z;
          if(Math.abs(dx) + Math.abs(dz) < 1e-6) return;
          controls.target.x += dx;
          controls.target.z += dz;
          camera.position.x += dx;
          camera.position.z += dz;
          // cancel in-flight floor pan xz so we don't yank back mid-zoom
          if(focusedBot) return; // keep orbit target locked to the bot
          if(desiredTarget){
            desiredTarget.x = controls.target.x;
            desiredTarget.z = controls.target.z;
          }
        });
      }, false);
    })();

    clock = new THREE.Clock();

    // lights
    scene.add(new THREE.HemisphereLight(0xfff2e4, 0xc4b4a0, 0.68));
    var amb = new THREE.AmbientLight(0xffe8d4, 0.32); scene.add(amb);

    var sun = new THREE.DirectionalLight(0xffffff, 1.05);
    sun.position.set(16, 30, 14);
    sun.castShadow = true;
    sun.shadow.mapSize.set(4096,4096);
    sun.shadow.camera.near = 1; sun.shadow.camera.far = 90;
    var d=24; sun.shadow.camera.left=-d; sun.shadow.camera.right=d; sun.shadow.camera.top=d+8; sun.shadow.camera.bottom=-d-6;
    sun.shadow.bias = -0.0005; sun.shadow.radius = 3;
    scene.add(sun);

    var fill = new THREE.DirectionalLight(0xffd9b8, 0.28); fill.position.set(-14, 12, -10); scene.add(fill);

    buildWorld();
    window.addEventListener("resize", onResize);
    animate();
  }

  function onResize(){
    var w=stage.clientWidth, h=Math.max(1,stage.clientHeight);
    var aspect=w/h, frustum=11;
    camera.left=-frustum*aspect; camera.right=frustum*aspect;
    camera.top=frustum; camera.bottom=-frustum;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio||1, 2));
    renderer.setSize(w,h);
  }

  /* ---------- materials ---------- */
  function std(color, opts){
    opts = opts||{};
    var m = new THREE.MeshStandardMaterial({ color:color, roughness:(opts.rough!=null?opts.rough:0.85), metalness:(opts.metal!=null?opts.metal:0.0) });
    if(opts.emissive){ m.emissive=new THREE.Color(opts.emissive); m.emissiveIntensity=(opts.ei!=null?opts.ei:1); }
    if(opts.transparent){ m.transparent=true; m.opacity=(opts.opacity!=null?opts.opacity:1); }
    return m;
  }

  /* ---------- warm palette + procedural wood ---------- */
  function woodTexture(opts){
    opts = opts||{};
    var c = document.createElement("canvas"); c.width = 256; c.height = 256;
    var ctx = c.getContext("2d");
    var base = opts.base || "#c4a574";
    var stripe = opts.stripe || "#a67c52";
    var dark = opts.dark || "#8b6844";
    ctx.fillStyle = base; ctx.fillRect(0,0,256,256);
    var plankH = 32;
    for(var y=0;y<256;y+=plankH){
      var shade = (y/plankH)%2===0 ? stripe : dark;
      ctx.fillStyle = shade;
      ctx.globalAlpha = 0.35 + ((y*13)%7)*0.02;
      ctx.fillRect(0, y, 256, plankH-2);
      ctx.globalAlpha = 0.55;
      ctx.fillStyle = dark;
      ctx.fillRect(0, y+plankH-2, 256, 2);
      // grain noise
      ctx.globalAlpha = 0.12;
      for(var i=0;i<14;i++){
        var gx = ((y*17+i*37)%240)+8;
        ctx.fillStyle = ((i+y)%3===0)?dark:base;
        ctx.fillRect(gx, y+4, 2+((i*y)%3), plankH-8);
      }
    }
    ctx.globalAlpha = 1;
    var tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(opts.rx||5, opts.ry||3.5);
    if("encoding" in tex) tex.encoding = THREE.sRGBEncoding;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = Math.min(8, (renderer && renderer.capabilities && renderer.capabilities.getMaxAnisotropy)
      ? renderer.capabilities.getMaxAnisotropy() : 8);
    tex.needsUpdate = true;
    return tex;
  }

  function woodMat(kind){
    // kind: "oak" | "walnut"
    var tex = (kind==="walnut")
      ? woodTexture({base:"#6b4a32", stripe:"#5a3c28", dark:"#3f2a1c", rx:4.5, ry:3.2})
      : woodTexture({base:"#d2b48c", stripe:"#c19a6b", dark:"#a67c52", rx:5, ry:3.5});
    var m = new THREE.MeshStandardMaterial({ map:tex, roughness:0.88, metalness:0.02, color:0xffffff });
    return m;
  }

  /* ---------- Bot avatars: real three.js meshes (eyeless), status-driven motion ---------- */
  // Open Bot Avatar remains vendored under vendor/open-bot-avatar/ (MIT) for reference,
  // but flat canvas billboards are replaced with volumetric geometry matching each shape.
  function statusToMood(status){
    var s = String(status||"").toLowerCase();
    if(s==="working") return "thinking";
    if(s==="done") return "happy";
    if(s==="waiting_user") return "thinking";
    if(s==="error") return "thinking";
    return "idle";
  }

  function hexToInt(c){
    var m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(c||""));
    if(!m) return 0x888888;
    var h = m[1];
    if(h.length===3) h = h[0]+h[0]+h[1]+h[1]+h[2]+h[2];
    return parseInt(h, 16);
  }

  function isDarkHex(c){
    var m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(c||""));
    if(!m) return false;
    var h = m[1];
    if(h.length===3) h = h[0]+h[0]+h[1]+h[1]+h[2]+h[2];
    var r=parseInt(h.slice(0,2),16), g=parseInt(h.slice(2,4),16), b=parseInt(h.slice(4,6),16);
    return (0.2126*r + 0.7152*g + 0.0722*b) < 40;
  }

  function botBodyMat(color, opts){
    opts = opts || {};
    // soft matte / satin vinyl-toy finish with gentle SSS-like lift
    return new THREE.MeshStandardMaterial({
      color: hexToInt(color),
      roughness: opts.roughness != null ? opts.roughness : 0.62,
      metalness: opts.metalness != null ? opts.metalness : 0.04,
      emissive: opts.emissive != null ? opts.emissive : hexToInt(color),
      emissiveIntensity: opts.ei != null ? opts.ei : 0.08,
      transparent: false,
      opacity: 1,
      depthWrite: true,
      side: THREE.FrontSide
    });
  }

  function roundedRectShape(w, h, radius){
    var hw=w/2, hh=h/2, r=Math.min(radius, w*0.49, h*0.49);
    var s = new THREE.Shape();
    s.moveTo(-hw+r, -hh);
    s.lineTo(hw-r, -hh);
    s.quadraticCurveTo(hw, -hh, hw, -hh+r);
    s.lineTo(hw, hh-r);
    s.quadraticCurveTo(hw, hh, hw-r, hh);
    s.lineTo(-hw+r, hh);
    s.quadraticCurveTo(-hw, hh, -hw, hh-r);
    s.lineTo(-hw, -hh+r);
    s.quadraticCurveTo(-hw, -hh, -hw+r, -hh);
    return s;
  }

  // Extrude in +Z from an XY silhouette so the mesh stands upright facing +Z.
  function puffExtrude(shape, depth, bevel){
    bevel = bevel == null ? 0.12 : bevel;
    var geo = new THREE.ExtrudeGeometry(shape, {
      depth: depth,
      bevelEnabled: true,
      bevelThickness: bevel,
      bevelSize: bevel * 0.9,
      bevelSegments: 12,
      curveSegments: 28
    });
    geo.center();
    geo.computeVertexNormals();
    return geo;
  }

  // Bake a mesh rotation into its geometry so anim tilt never fights rest pose.
  function bakeMeshRotation(mesh, rx, ry, rz){
    if(!mesh || !mesh.geometry) return mesh;
    mesh.geometry = mesh.geometry.clone();
    mesh.geometry.rotateX(rx||0);
    mesh.geometry.rotateY(ry||0);
    mesh.geometry.rotateZ(rz||0);
    mesh.geometry.computeVertexNormals();
    mesh.rotation.set(0,0,0);
    return mesh;
  }

  // Shift geometry so its lowest Y sits at y=0 (base flat on floor/seat).
  function plantOnFloor(mesh){
    if(!mesh || !mesh.geometry) return mesh;
    mesh.geometry.computeBoundingBox();
    var bb = mesh.geometry.boundingBox;
    if(!bb) return mesh;
    mesh.geometry.translate(0, -bb.min.y, 0);
    mesh.geometry.computeBoundingBox();
    mesh.geometry.computeVertexNormals();
    mesh.position.y = 0;
    return mesh;
  }

  function addSoftFill(g){
    // very soft local fill — no dark-background rim hacks
    var fill = new THREE.PointLight(0xfff6ea, 0.22, 2.0, 2);
    fill.position.set(0.25, 0.55, 0.55); g.add(fill);
  }

  // White vertical pill eyes (vinyl-toy), slightly embossed on upper front (+Z).
  function addBotEyes(g, shape){
    var cfgMap = {
      pumpkin:  { y:0.55, z:0.50, spacing:0.26, scale:0.100 },
      cloud:    { y:0.52, z:0.42, spacing:0.26, scale:0.095 },
      wedge:    { y:0.48, z:0.30, spacing:0.22, scale:0.090 },
      flower:   { y:0.48, z:0.28, spacing:0.24, scale:0.088 },
      hex:      { y:0.48, z:0.30, spacing:0.24, scale:0.090 },
      sparkle:  { y:0.52, z:0.26, spacing:0.22, scale:0.086 },
      teardrop: { y:0.55, z:0.40, spacing:0.24, scale:0.100 },
      egg: {y:0.52, z:0.38, spacing:0.34, scale:0.11},
      cube:     { y:0.50, z:0.36, spacing:0.24, scale:0.092 },
      blob:     { y:0.50, z:0.44, spacing:0.26, scale:0.095 }
    };
    var cfg = cfgMap[shape] || cfgMap.blob;
    var eyes = new THREE.Group(); eyes.name = "eyes";
    eyes.position.set(0, cfg.y, cfg.z);
    var recessMat = new THREE.MeshStandardMaterial({
      color: 0x2a2a2a, roughness: 0.85, metalness: 0.0,
      emissive: 0x000000, emissiveIntensity: 0,
      transparent: false, opacity: 1, depthWrite: true
    });
    var eyeMat = new THREE.MeshStandardMaterial({
      color: 0xffffff, roughness: 0.4, metalness: 0.02,
      emissive: 0xffffff, emissiveIntensity: 0.28,
      transparent: false, opacity: 1, depthWrite: true
    });
    var lids = [];
    [-1, 1].forEach(function(side){
      var eye = new THREE.Group();
      eye.position.x = side * cfg.spacing * 0.5;
      var r = cfg.scale * 0.45;
      var h = cfg.scale * 1.7;
      var well = new THREE.Mesh(new THREE.CylinderGeometry(r*1.25, r*1.25, h*1.15, 20), recessMat);
      well.position.z = -r*0.55; eye.add(well);
      var cyl = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 20), eyeMat);
      cyl.position.z = r*0.15; cyl.castShadow = true; eye.add(cyl);
      var c1 = new THREE.Mesh(new THREE.SphereGeometry(r, 16, 12), eyeMat);
      c1.position.set(0, h/2, r*0.15); eye.add(c1);
      var c2 = new THREE.Mesh(new THREE.SphereGeometry(r, 16, 12), eyeMat);
      c2.position.set(0, -h/2, r*0.15); eye.add(c2);
      eyes.add(eye);
      lids.push(eye);
    });
    g.add(eyes);
    g.userData.eyeLids = lids;
    g.userData.blinkSeed = (shape || "x").length * 12.9898 + cfg.scale * 100;
    g.userData.eyePillH = 1;
  }

  function blinkAmount(seed, t){
    var SLOT = 4.2, DUR = 0.19;
    var slot = Math.floor(t / SLOT);
    var closure = 0;
    function noise(s, n){
      var x = Math.sin(s * 127.1 + n * 311.7) * 43758.5453;
      return x - Math.floor(x);
    }
    for(var s = slot - 1; s <= slot; s++){
      var start = s * SLOT + 0.5 + noise(seed, s * 2) * 2.9;
      var starts = noise(seed, s * 2 + 1) > 0.8 ? [start, start + 0.34] : [start];
      for(var i=0;i<starts.length;i++){
        var u = (t - starts[i]) / DUR;
        if(u > 0 && u < 1) closure = Math.max(closure, Math.sin(Math.PI * u));
      }
    }
    return closure;
  }

  // ---- upright vinyl shapes: main axis = +Y, face = +Z, base planted ----

  function makePumpkinMesh(color){
    var g = new THREE.Group();
    var mat = botBodyMat(color, {roughness:0.58, metalness:0.03, ei:0.09});
    var body = new THREE.Mesh(new THREE.SphereGeometry(0.40, 48, 36), mat);
    body.scale.set(1.18, 0.95, 1.08); body.castShadow = true; body.receiveShadow = true; g.add(body);
    for(var i=0;i<6;i++){
      var a = (i/6)*Math.PI*2;
      var lobe = new THREE.Mesh(new THREE.SphereGeometry(0.30, 32, 24), mat);
      lobe.position.set(Math.cos(a)*0.22, 0.02, Math.sin(a)*0.20);
      lobe.scale.set(0.85, 1.05, 0.9);
      lobe.castShadow = true; g.add(lobe);
    }
    var stemMat = botBodyMat("#5a8a3a", {roughness:0.7, ei:0.04});
    var stem = new THREE.Mesh(new THREE.SphereGeometry(0.09, 16, 12), stemMat);
    stem.scale.set(0.7, 1.4, 0.7); stem.position.y = 0.48; g.add(stem);
    // plant: spheres centered at 0 → lift so base clears floor
    g.position.y = 0.40;
    addSoftFill(g);
    return g;
  }

  function makeCloudMesh(color){
    var g = new THREE.Group();
    var mat = botBodyMat(color, {roughness:0.6, ei:0.09});
    function puff(x,y,z,r,sx,sy,sz){
      var m = new THREE.Mesh(new THREE.SphereGeometry(r, 36, 28), mat);
      m.position.set(x,y,z);
      m.scale.set(sx||1, sy||1, sz||1);
      m.castShadow = true; m.receiveShadow = true; g.add(m);
    }
    // upright puffy lobes (ref orange) — stacked vertically, sits on bottom puffs
    puff(0, 0.34, 0, 0.34, 1.05, 0.95, 1.0);
    puff(-0.28, 0.26, 0.06, 0.26, 1.0, 1.0, 1.0);
    puff(0.30, 0.28, -0.04, 0.28, 1.0, 0.95, 1.0);
    puff(-0.10, 0.56, -0.04, 0.24, 1.05, 1.0, 1.0);
    puff(0.14, 0.54, 0.08, 0.22, 1.0, 1.0, 1.0);
    puff(0.02, 0.14, 0.18, 0.20, 1.1, 0.85, 1.0);
    puff(-0.16, 0.16, -0.14, 0.18, 1.0, 0.9, 1.0);
    addSoftFill(g);
    return g;
  }

  function makeWedgeMesh(color){
    var g = new THREE.Group();
    var mat = botBodyMat(color, {roughness:0.56, ei:0.09});
    // clear upright triangle: wide flat base, apex straight up, face +Z
    var shape = new THREE.Shape();
    var W = 0.62, H = 0.86, r = 0.14;
    shape.moveTo(-W+r, 0);
    shape.lineTo(W-r, 0);
    shape.quadraticCurveTo(W, 0, W-r*0.7, r*0.85);
    shape.lineTo(r*0.45, H-r*0.7);
    shape.quadraticCurveTo(0, H, -r*0.45, H-r*0.7);
    shape.lineTo(-W+r*0.7, r*0.85);
    shape.quadraticCurveTo(-W, 0, -W+r, 0);
    var geo = puffExtrude(shape, 0.36, 0.12);
    var body = new THREE.Mesh(geo, mat);
    plantOnFloor(body);
    body.castShadow = true; body.receiveShadow = true; g.add(body);
    // soft corner & tip puffs (keep silhouette triangular)
    var tip = new THREE.Mesh(new THREE.SphereGeometry(0.14, 24, 18), mat);
    tip.position.set(0, 0.82, 0); tip.castShadow = true; g.add(tip);
    var bl = new THREE.Mesh(new THREE.SphereGeometry(0.16, 22, 16), mat);
    bl.position.set(-0.42, 0.14, 0); g.add(bl);
    var br = new THREE.Mesh(new THREE.SphereGeometry(0.16, 22, 16), mat);
    br.position.set(0.42, 0.14, 0); g.add(br);
    var belly = new THREE.Mesh(new THREE.SphereGeometry(0.22, 28, 20), mat);
    belly.position.set(0, 0.36, 0.12); belly.scale.set(1.2, 1.05, 0.65); g.add(belly);
    addSoftFill(g);
    return g;
  }

  function makeFlowerMesh(color){
    var g = new THREE.Group();
    var mat = botBodyMat(color, {roughness:0.56, ei:0.09});
    // upright 4-lobe clover standing on edge (face +Z), like a chunky coin
    var shape = new THREE.Shape();
    var lobes = 4, R = 0.42, pr = 0.22;
    for(var i=0;i<lobes;i++){
      var a0 = (i/lobes)*Math.PI*2 - Math.PI/2;
      var cx = Math.cos(a0)*R*0.55, cy = Math.sin(a0)*R*0.55;
      var steps = 16;
      for(var s=0;s<=steps;s++){
        var t = s/steps;
        var a = a0 - Math.PI/lobes + t*(Math.PI*2/lobes);
        var px = cx + Math.cos(a)*pr;
        var py = cy + Math.sin(a)*pr;
        if(i===0 && s===0) shape.moveTo(px, py);
        else shape.lineTo(px, py);
      }
    }
    shape.closePath();
    var geo = puffExtrude(shape, 0.34, 0.13);
    var body = new THREE.Mesh(geo, mat);
    plantOnFloor(body);
    body.castShadow = true; body.receiveShadow = true; g.add(body);
    // center + lobe sphere puffs (in XY, slight Z)
    var center = new THREE.Mesh(new THREE.SphereGeometry(0.18, 28, 22), mat);
    center.position.set(0, 0.42, 0); center.castShadow = true; g.add(center);
    for(var i=0;i<4;i++){
      var a = (i/4)*Math.PI*2 - Math.PI/2;
      var petal = new THREE.Mesh(new THREE.SphereGeometry(0.22, 28, 20), mat);
      petal.position.set(Math.cos(a)*0.28, 0.42+Math.sin(a)*0.28, 0.02);
      petal.scale.set(1.05, 1.05, 0.85);
      petal.castShadow = true; g.add(petal);
    }
    addSoftFill(g);
    return g;
  }

  function makeHexMesh(color){
    var g = new THREE.Group();
    var mat = botBodyMat(color, {roughness:0.55, ei:0.09});
    // upright flat-bottom hex, face +Z (NO lay-flat rotateX)
    var R = 0.44, shape = new THREE.Shape();
    for(var i=0;i<6;i++){
      var a = (i/6)*Math.PI*2; // flat top & bottom
      var x = Math.cos(a)*R, y = Math.sin(a)*R;
      if(i===0) shape.moveTo(x,y); else shape.lineTo(x,y);
    }
    shape.closePath();
    var geo = puffExtrude(shape, 0.34, 0.13);
    var hex = new THREE.Mesh(geo, mat);
    plantOnFloor(hex);
    hex.castShadow = true; hex.receiveShadow = true; g.add(hex);
    // edge puffs in the vertical plane
    for(var i=0;i<6;i++){
      var a = (i/6)*Math.PI*2;
      var bump = new THREE.Mesh(new THREE.SphereGeometry(0.14, 22, 16), mat);
      bump.position.set(Math.cos(a)*0.34, 0.40+Math.sin(a)*0.34, 0.02);
      bump.scale.set(1.0, 1.0, 0.85);
      g.add(bump);
    }
    var belly = new THREE.Mesh(new THREE.SphereGeometry(0.24, 28, 20), mat);
    belly.position.set(0, 0.40, 0.12); belly.scale.set(1.1, 1.05, 0.7); g.add(belly);
    addSoftFill(g);
    return g;
  }

  function makeSparkleMesh(color){
    var g = new THREE.Group();
    var mat = botBodyMat(color, {roughness:0.55, ei:0.10});
    // upright 4-point star in XY (vertical), chunky depth in Z
    var shape = new THREE.Shape();
    var outer = 0.52, inner = 0.18;
    for(var i=0;i<8;i++){
      var a = (i/8)*Math.PI*2 - Math.PI/2;
      var rad = (i%2===0) ? outer : inner;
      var x = Math.cos(a)*rad, y = Math.sin(a)*rad;
      if(i===0) shape.moveTo(x,y); else shape.lineTo(x,y);
    }
    shape.closePath();
    var geo = puffExtrude(shape, 0.32, 0.12);
    var body = new THREE.Mesh(geo, mat);
    plantOnFloor(body);
    body.castShadow = true; body.receiveShadow = true; g.add(body);
    // sphere arm puffs along vertical/horizontal
    var core = new THREE.Mesh(new THREE.SphereGeometry(0.20, 32, 24), mat);
    core.position.set(0, 0.48, 0); core.castShadow = true; g.add(core);
    for(var i=0;i<4;i++){
      var a = (i/4)*Math.PI*2 - Math.PI/2;
      for(var k=1;k<=3;k++){
        var rr = 0.16 - k*0.030;
        var arm = new THREE.Mesh(new THREE.SphereGeometry(Math.max(0.06, rr), 20, 16), mat);
        arm.position.set(Math.cos(a)*0.16*k, 0.48+Math.sin(a)*0.16*k, 0.02);
        arm.castShadow = true; g.add(arm);
      }
    }
    addSoftFill(g);
    return g;
  }

  function makeTeardropMesh(color){
    var g = new THREE.Group();
    // tip UP, round bottom planted on floor (ref red)
    var pts = [];
    for(var i=0;i<=64;i++){
      var t = i/64;                 // 0 tip → 1 base
      var y = 0.92*(1-t);
      var r = 0.42 * Math.sin(Math.PI * Math.pow(Math.min(1, t*1.05), 0.75));
      if(t < 0.03) r = 0.06 + t*2;  // rounded tip
      if(t > 0.92) r *= (1 - (t-0.92)/0.08*0.15);
      pts.push(new THREE.Vector2(Math.max(0.02, r), y));
    }
    var geo = new THREE.LatheGeometry(pts, 64);
    geo.computeVertexNormals();
    var mat = botBodyMat(color, {roughness:0.55, metalness:0.03, ei:0.07});
    var body = new THREE.Mesh(geo, mat);
    plantOnFloor(body);
    body.castShadow = true; body.receiveShadow = true; g.add(body);
    // opaque underside sphere (closed, sits on seat)
    var base = new THREE.Mesh(new THREE.SphereGeometry(0.36, 36, 28), mat);
    base.position.set(0, 0.28, 0); base.scale.set(1.05, 0.85, 1.05);
    base.castShadow = true; g.add(base);
    var belly = new THREE.Mesh(new THREE.SphereGeometry(0.28, 32, 24), mat);
    belly.position.set(0, 0.36, 0.08); belly.scale.set(1.1, 0.95, 1.0);
    belly.castShadow = true; g.add(belly);
    addSoftFill(g);
    return g;
  }

  function makeEggMesh(color){
    // soft-vinyl egg fallback (lathe-ish via scaled sphere + taper via morph-free squash)
    var g = new THREE.Group();
    var mat = botBodyMat(color, {roughness:0.52, metalness:0.02, ei:0.05});
    // main egg body: elongated sphere, fatter low
    var geo = new THREE.SphereGeometry(0.40, 40, 32);
    // non-uniform scale approximates egg silhouette
    var mesh = new THREE.Mesh(geo, mat);
    mesh.scale.set(0.92, 1.18, 0.92);
    mesh.position.y = 0.44;
    mesh.castShadow = true; mesh.receiveShadow = true;
    g.add(mesh);
    // slight lower belly puff
    var belly = new THREE.Mesh(new THREE.SphereGeometry(0.28, 28, 20), mat);
    belly.scale.set(1.15, 0.72, 1.1);
    belly.position.y = 0.28;
    belly.castShadow = true;
    g.add(belly);
    addBotEyes(g, "egg");
    return g;
  }

  function makeRoundedCubeMesh(color){
    var g = new THREE.Group();
    var mat = botBodyMat(color, {roughness:0.58, ei:0.09});
    var shape = roundedRectShape(0.72, 0.72, 0.28);
    var geo = puffExtrude(shape, 0.55, 0.14);
    var cube = new THREE.Mesh(geo, mat);
    plantOnFloor(cube);
    cube.castShadow = true; cube.receiveShadow = true; g.add(cube);
    var belly = new THREE.Mesh(new THREE.SphereGeometry(0.30, 32, 24), mat);
    belly.position.set(0, 0.38, 0.10); belly.scale.set(1.05, 1.05, 0.8); g.add(belly);
    addSoftFill(g);
    return g;
  }


  // Blender parametric GLBs (office3d/tools/build_bots.py). Cache-bust on each vN pass.
  var GLB_CACHE_BUST = "botloop1793717949";
  var gltfLoader = (typeof THREE !== "undefined" && THREE.GLTFLoader) ? new THREE.GLTFLoader() : null;

  function attachShapeToBot(name, sh){
    var o = botObjs[name]; if(!o || !sh) return;
    if(o.shapeGroup) o.group.remove(o.shapeGroup);
    sh.group.position.y = 0.02;
    o.group.add(sh.group);
    o.shapeGroup = sh.group;
    o.mats = sh.mats && sh.mats.length ? sh.mats.slice() : [];
    sh.group.traverse(function(c){ if(c.isMesh && c.material && o.mats.indexOf(c.material)<0) o.mats.push(c.material); });
    for(var i=0;i<anim.length;i++){
      if(anim[i].name===name && anim[i].type==="bot"){ anim[i].obj = sh.group; break; }
    }
  }

  function shapeFromGlbScene(sceneRoot){
    var g = new THREE.Group();
    // GLB is Y-up / +Z face from Blender export_yup; build_bots.py already normalizes ~0.92 tall.
    g.add(sceneRoot);
    g.updateMatrixWorld(true);
    try{
      var all=[], eyes=[];
      sceneRoot.traverse(function(c){ if(c.isMesh){ all.push(c); if(/eye/i.test(c.name)||(c.material&&/eye/i.test(c.material.name||""))) eyes.push(c); } });
      if(!eyes.length && all.length>2){
        all.sort(function(a,b){ var sa=new THREE.Box3().setFromObject(a).getSize(new THREE.Vector3()), sb=new THREE.Box3().setFromObject(b).getSize(new THREE.Vector3()); return sa.x*sa.y*sa.z - sb.x*sb.y*sb.z; });
        eyes=all.slice(0,2);
      }
      if(eyes.length){
        var bc=new THREE.Box3().setFromObject(sceneRoot).getCenter(new THREE.Vector3()), ec=new THREE.Vector3();
        eyes.forEach(function(e){ ec.add(new THREE.Box3().setFromObject(e).getCenter(new THREE.Vector3())); }); ec.multiplyScalar(1/eyes.length);
        var dx=ec.x-bc.x, dz=ec.z-bc.z;
        if(dx*dx+dz*dz>1e-6){ sceneRoot.rotation.y += -Math.atan2(dx, dz); g.updateMatrixWorld(true); }
      }
    }catch(_e){}
    var box = new THREE.Box3().setFromObject(g);
    var size = new THREE.Vector3(); box.getSize(size);
    // Only correct tiny drift — never inflate (unapplied Blender scales used to blow XZ up).
    if(size.y > 1e-4 && (size.y < 0.80 || size.y > 1.15)){
      var s = 0.92 / size.y;
      g.scale.setScalar(s);
      g.updateMatrixWorld(true);
      box.setFromObject(g);
    }
    box.setFromObject(g);
    g.position.y -= box.min.y;
    var mats = [];
    g.traverse(function(c){
      if(c.isMesh){
        c.castShadow = true; c.receiveShadow = true;
        if(c.material){
          // Keep Blender vinyl gloss
          if(c.material.metalness != null) c.material.metalness = Math.min(c.material.metalness, 0.08);
          if(mats.indexOf(c.material)<0) mats.push(c.material);
        }
      }
    });
    return { group:g, mats:mats, billboard:null, avatar:null, fromGlb:true };
  }

  function tryLoadBotGlb(name){
    if(!gltfLoader) return;
    var r = ROSTER_BY_NAME[name]; if(!r || !r.glb) return;
    var url = "/office3d/models/" + r.glb + ".glb?v=" + GLB_CACHE_BUST;
    gltfLoader.load(url, function(gltf){
      if(!botObjs[name]) return;
      try {
        var sh = shapeFromGlbScene(gltf.scene);
        attachShapeToBot(name, sh);
        botObjs[name].fromGlb = true;
      } catch(err){
        console.warn("GLB attach failed for", name, err);
      }
    }, undefined, function(err){
      console.warn("GLB missing/failed for", name, "— keeping procedural", err && err.message);
    });
  }

  function makeShape(shape, color){
    var g;
    switch(shape){
      case "sphere":
      case "blob":
      case "pumpkin": g = (shape==="sphere"||shape==="blob") ? (function(){ var gg=new THREE.Group(); var m=new THREE.Mesh(new THREE.SphereGeometry(0.44,48,36), botBodyMat(color)); m.position.y=0.42; m.castShadow=true; m.receiveShadow=true; gg.add(m); return gg; })() : makePumpkinMesh(color); break;
      case "cloud": g = makeCloudMesh(color); break;
      case "triangle": case "wedge": g = makeWedgeMesh(color); break;
      case "flower": g = makeFlowerMesh(color); break;
      case "hex": g = makeHexMesh(color); break;
      case "sparkle": g = makeSparkleMesh(color); break;
      case "teardrop": g = makeTeardropMesh(color); break;
      case "egg": g = makeEggMesh(color); break;
      case "cube": case "house": g = makeRoundedCubeMesh(color); break;
      default:
        g = new THREE.Group();
        var m = new THREE.Mesh(new THREE.SphereGeometry(0.44, 48, 36), botBodyMat(color));
        m.scale.set(1.05, 0.98, 1.05);
        m.position.y = 0.42; m.castShadow = true; m.receiveShadow = true; g.add(m);
        addSoftFill(g);
        shape = "blob";
    }
    addBotEyes(g, shape);
    var mats = [];
    g.traverse(function(c){
      if(c.isMesh && c.material){
        if(c.material.transparent && c.material.opacity < 1 && c.parent && c.parent.name!=="eyes"){
          c.material.transparent = false; c.material.opacity = 1; c.material.depthWrite = true;
        }
        if(mats.indexOf(c.material)<0) mats.push(c.material);
      }
    });
    return { group:g, mats:mats, billboard:null, avatar:null };
  }

    /* ---------- furniture collision (XZ AABB) ---------- */
  function registerFurniture(label, floor, x, z, w, d, rot, groupId){
    rot = rot || 0;
    // axis-aligned bounds of a rotated rectangle (supports any yaw)
    var hw = w/2, hd = d/2;
    var c = Math.cos(rot), s = Math.sin(rot);
    var corners = [[-hw,-hd],[hw,-hd],[hw,hd],[-hw,hd]];
    var minX=Infinity, maxX=-Infinity, minZ=Infinity, maxZ=-Infinity;
    corners.forEach(function(p){
      var wx = x + p[0]*c - p[1]*s;
      var wz = z + p[0]*s + p[1]*c;
      if(wx<minX)minX=wx; if(wx>maxX)maxX=wx;
      if(wz<minZ)minZ=wz; if(wz>maxZ)maxZ=wz;
    });
    furnitureBoxes.push({
      label:label, floor:floor, groupId:groupId||label,
      minX:minX, maxX:maxX, minZ:minZ, maxZ:maxZ,
      x:x, z:z, w:w, d:d, rot:rot
    });
  }

  function boxesOverlap(a, b, pad){
    pad = pad || 0.02;
    return a.minX < b.maxX - pad && a.maxX > b.minX + pad &&
           a.minZ < b.maxZ - pad && a.maxZ > b.minZ + pad;
  }

  function checkFurnitureCollisions(){
    furnitureCollisions = [];
    for(var i=0;i<furnitureBoxes.length;i++){
      for(var j=i+1;j<furnitureBoxes.length;j++){
        var a=furnitureBoxes[i], b=furnitureBoxes[j];
        if(a.floor !== b.floor) continue;
        if(a.groupId && a.groupId === b.groupId) continue; // desk+own chair etc.
        if(boxesOverlap(a,b)){
          furnitureCollisions.push({a:a.label, b:b.label, floor:a.floor});
        }
      }
    }
    if(furnitureCollisions.length){
      console.warn("[office3d] furniture overlaps:", furnitureCollisions.length, furnitureCollisions);
    } else {
      console.info("[office3d] furniture overlaps: 0");
    }
    return furnitureCollisions;
  }

  /* ---------- world ---------- */
  function buildWorld(){
    // ground
    var ground = new THREE.Mesh(new THREE.PlaneGeometry(90,90), std(0xd9cfc0,{rough:1}));
    ground.rotation.x = -Math.PI/2; ground.position.y = -0.02; ground.receiveShadow = true; scene.add(ground);

    var grid = new THREE.GridHelper(80, 40, 0xc4b8a6, 0xd6cab8);
    grid.material.opacity=0.5; grid.material.transparent=true; grid.position.y=0.01; scene.add(grid);

    // building shell — segmented per floor for dollhouse cutaway
    var W=14, D=10, H=BUILDING_H, t=0.3;
    // foundation skirt — perimeter only so F1 wood plank top stays visible (no z-fight / bury)
    var plinthMat = std(0xd6cab8,{rough:0.95});
    var pH = 0.12, pY = 0.05;           // top at 0.11, below F1 slab top (BASE_Y)
    var outW = W + 0.55, outD = D + 0.55, thick = 0.52;
    // inner opening under the wood slab (13.4 × 9.4) so oak shows through
    function plinthBox(w, d, x, z){
      var m = new THREE.Mesh(new THREE.BoxGeometry(w, pH, d), plinthMat);
      m.position.set(x, pY, z); m.receiveShadow = true; m.castShadow = true; scene.add(m);
    }
    plinthBox(outW, thick, 0, -(outD/2 - thick/2));
    plinthBox(outW, thick, 0,  (outD/2 - thick/2));
    plinthBox(thick, outD - 2*thick, -(outW/2 - thick/2), 0);
    plinthBox(thick, outD - 2*thick,  (outW/2 - thick/2), 0);
    var ascending = FLOORS.slice().sort(function(a,b){ return a.y-b.y; });
    ascending.forEach(function(f, i){
      var bottom = (i===0) ? 0.0 : f.y;
      var top = (i===ascending.length-1) ? H : ascending[i+1].y;
      var g = new THREE.Group(); g.name = "floor-"+f.n;
      floorGroups[f.n] = g; scene.add(g);
      buildShellSlice(g, W, D, bottom, top, t);
      // tag east (+X, faces default camera) shell pieces for observed-floor slide-out
      eastWalls[f.n] = { p:0, h:(top-bottom), meshes:[] };
      g.traverse(function(m){
        if(!m.isMesh) return;
        if(m.position.x > W/2 - 0.75){
          m.material = m.material.clone(); m.material.transparent = true;
          m.userData.eastBaseY = m.position.y; m.userData.eastBaseOp = (m.material.opacity==null?1:m.material.opacity);
          eastWalls[f.n].meshes.push(m);
        }
      });
    });

    // floors + furniture (each lives in its own group)
    FLOORS.forEach(function(f){ buildFloor(f.n, f.y); });

    // roof cap (thin) — separate group, only visible on the top floor.
    // It is glassy so the F4 suites stay readable through the dollhouse cap.
    roofGroup = new THREE.Group(); roofGroup.name = "roof"; scene.add(roofGroup);
    var roof = new THREE.Mesh(new THREE.BoxGeometry(W+0.4, 0.28, D+0.4),
      std(0xe8dcc8,{rough:0.9,transparent:true,opacity:0.08}));
    roof.material.depthWrite = false;
    roof.position.set(0,H+0.14,0); roof.castShadow=false; roofGroup.add(roof);

    // elevator shaft (right side)
    buildElevator();
  }

  function buildShellSlice(group, W, D, bottom, top, t){
    var h = top - bottom;
    if(h <= 0.001) return;
    var cy = bottom + h/2;
    var shellMat = std(0xf0e6d8,{rough:0.9});
    var bandMat  = std(0x3a2f28,{rough:0.5,metal:0.25});
    var glassMat = std(0xa8c8e0,{transparent:true,opacity:0.35,rough:0.06,metal:0.1,emissive:0x88aacc,ei:0.12});
    var mullMat  = std(0x4a3b32,{rough:0.5,metal:0.15});
    var sillMat  = std(0x5a4638,{rough:0.55,metal:0.12});

    function addBox(w,hh,dd,mat,x,y,z){
      var m=new THREE.Mesh(new THREE.BoxGeometry(w,hh,dd),mat);
      m.position.set(x,y,z); m.castShadow=true; m.receiveShadow=true; group.add(m); return m;
    }
    // left / right walls, sliced to this floor band
    // side walls cut around a see-through window band (single wall, no inner dup)
    var bandH = Math.min(1.4, h*0.55), bandD = D-1.6;
    var sideGlass = std(0xa8c8e0,{transparent:true,opacity:0.16,rough:0.05,metal:0.05});
    sideGlass.depthWrite = false; sideGlass.side = THREE.DoubleSide;
    [-1,1].forEach(function(sx){
      var x = sx*W/2, lo = (h-bandH)/2;
      addBox(t,lo,D,shellMat, x, bottom+lo/2, 0);                 // below band
      addBox(t,lo,D,shellMat, x, top-lo/2, 0);                    // above band
      addBox(t,bandH,(D-bandD)/2,shellMat, x, cy, -(D/2-(D-bandD)/4)); // back pier
      addBox(t,bandH,(D-bandD)/2,shellMat, x, cy,  (D/2-(D-bandD)/4)); // front pier
      var gp = new THREE.Mesh(new THREE.PlaneGeometry(bandD, bandH), sideGlass);
      gp.rotation.y = Math.PI/2; gp.position.set(x, cy, 0); gp.renderOrder = 2; group.add(gp);
      addBox(t+0.04,0.06,bandD,mullMat, x, cy-bandH/2, 0);
      addBox(t+0.04,0.06,bandD,mullMat, x, cy+bandH/2, 0);
    });
    // front edge columns (open front +Z)
    addBox(0.5,h,0.5,shellMat, -W/2+0.35, cy, D/2-0.35);
    addBox(0.5,h,0.5,shellMat,  W/2-0.35, cy, D/2-0.35);
    // side window band centred in the slice


    // BACK EXTERIOR: one wall at the floor edge, real openings, see-through glass
    var wallZ = -4.70 - t*0.5;
    var winH = Math.min(1.65, h*0.52);
    var winY = bottom + Math.min(h*0.45, 1.65);
    var bayW = (W - 1.0) / 5, paneW = bayW * 0.78;
    var winB = winY - winH/2, winT = winY + winH/2;
    addBox(W, winB-bottom, t, shellMat, 0, (bottom+winB)/2, wallZ);   // below windows
    addBox(W, top-winT, t, shellMat, 0, (winT+top)/2, wallZ);         // above windows
    var backGlass = std(0xa8c8e0,{transparent:true,opacity:0.16,rough:0.05,metal:0.05});
    backGlass.depthWrite = false; backGlass.side = THREE.DoubleSide;
    var edges = [-W/2];
    for(var i=0;i<5;i++){
      var wx = -W/2 + 0.5 + bayW*(i+0.5);
      edges.push(wx-paneW/2, wx+paneW/2);
      var pane = new THREE.Mesh(new THREE.PlaneGeometry(paneW, winH), backGlass);
      pane.position.set(wx, winY, wallZ); pane.renderOrder = 2; group.add(pane);
      addBox(paneW+0.14, 0.07, t+0.04, mullMat, wx, winT, wallZ);
      addBox(paneW+0.2, 0.07, t+0.12, sillMat, wx, winB-0.03, wallZ);
      addBox(0.045, winH, 0.05, mullMat, wx, winY, wallZ);
      addBox(paneW, 0.045, 0.05, mullMat, wx, winY, wallZ);
    }
    edges.push(W/2);
    for(var k=0;k<edges.length;k+=2){ var pw=edges[k+1]-edges[k]; if(pw>0.01) addBox(pw, winH, t, shellMat, (edges[k]+edges[k+1])/2, winY, wallZ); }
  }

  function buildFloor(n, y){
    var group = floorGroups[n];
    if(!group) return;
    var exec = (n===4);

    // wood-plank slab — walnut on suites, warm oak below
    // slab top sits at y (=FLOOR_Y). F1 (y=BASE_Y) clears the perimeter plinth skirt.
    var slabMat = woodMat(exec ? "walnut" : "oak");
    var slabW = exec?14.2:13.4, slabD = exec?10.2:9.4;
    var slab = new THREE.Mesh(new THREE.BoxGeometry(slabW, 0.28, slabD), slabMat);
    slab.position.set(0,y-0.14,0); slab.receiveShadow=true; slab.castShadow=true; group.add(slab);
    // thin finish deck slightly above slab top — crisp wood read, no z-fight with skirt
    var deck = new THREE.Mesh(new THREE.BoxGeometry(slabW-0.04, 0.02, slabD-0.04), slabMat.clone());
    deck.position.set(0, y+0.01, 0); deck.receiveShadow=true; group.add(deck);

    // interior rear wall — opaque plaster (no giant translucent brown sheet)
    var accentColors = {1:0xe8dcc8, 2:0xe4e8e4, 3:0xe8e0d4, 4:0xe8dcc8};
    var accent = new THREE.Mesh(new THREE.BoxGeometry(12.6, 2.35, 0.10), std(accentColors[n]||0xe8dcc8,{rough:0.92}));
    /* single back wall now lives in buildShellSlice */

    var deskMat = std(0xc9a66b,{rough:0.65});           // light wood legs
    var topMat  = std(0xd9b98a,{rough:0.72});           // warm desk tops
    var darkMat = std(0x3a2f28,{rough:0.45,metal:0.18}); // bronze/charcoal
    var stoolMat= std(0xb08968,{rough:0.7});
    var potMat  = std(0xc4785a,{rough:0.75});            // terracotta pots
    var leafMat = std(0x2f9e5b,{rough:0.8});
    var leatherMat = std(0x6b3f2a,{rough:0.78});         // cognac leather
    var leatherLite = std(0x8a5538,{rough:0.8});

    function makeDesk(x,z,w,rot,tag){
      w = w||DESK_W||1.55;
      rot = rot||0;
      tag = tag || ("desk-"+n+"-"+furnitureBoxes.length);
      var dg=new THREE.Group(); dg.position.set(x,y,z); dg.rotation.y=rot;
      var top=new THREE.Mesh(new THREE.BoxGeometry(w,0.1,1.05), topMat); top.position.y=0.78; top.castShadow=true; top.receiveShadow=true; dg.add(top);
      var hx=w*0.45;
      [-hx,hx].forEach(function(lx){ var leg=new THREE.Mesh(new THREE.BoxGeometry(0.09,0.78,0.85), deskMat); leg.position.set(lx,0.39,0); leg.castShadow=true; dg.add(leg); });
      // monitor on -localZ; screen faces +localZ (toward the chair)
      var base=new THREE.Mesh(new THREE.BoxGeometry(0.55,0.04,0.38), darkMat); base.position.set(0,0.85,-0.12); dg.add(base);
      var lid=new THREE.Mesh(new THREE.BoxGeometry(0.55,0.38,0.03), darkMat); lid.position.set(0,1.02,-0.30); lid.rotation.x=-0.32; dg.add(lid);
      // chair on +localZ, facing the desk/monitor — clear of the desktop
      var seat=new THREE.Mesh(new THREE.CylinderGeometry(0.28,0.28,0.08,16), stoolMat); seat.position.set(0,0.5,0.95); seat.castShadow=true; dg.add(seat);
      var post=new THREE.Mesh(new THREE.CylinderGeometry(0.05,0.05,0.5,10), darkMat); post.position.set(0,0.25,0.95); dg.add(post);
      var back=new THREE.Mesh(new THREE.BoxGeometry(0.48,0.42,0.08), stoolMat); back.position.set(0,0.76,1.14); dg.add(back);
      group.add(dg);
      // desk top + occupant chair as separate AABBs sharing groupId (no self-hit)
      registerFurniture(tag+"-top", n, x, z, w+0.1, 1.15, rot, tag);
      var seatDist = 0.95;
      var sx = x + Math.sin(rot)*seatDist, sz = z + Math.cos(rot)*seatDist;
      registerFurniture(tag+"-seat", n, sx, sz, 0.65, 0.70, rot, tag);
    }

    function makeGuestChair(cx,cz,rot,leather,tag){
      // makeLoungeChair already registers its AABB
      makeLoungeChair(cx,cz,rot,leather);
    }

    function makeCoffeeTable(cx,cz,w,d,tag){
      w = w||1.1; d = d||0.6;
      var tg=new THREE.Group(); tg.position.set(cx,y,cz);
      var top=new THREE.Mesh(new THREE.BoxGeometry(w,0.06,d), topMat); top.position.y=0.38; top.castShadow=true; top.receiveShadow=true; tg.add(top);
      var apron=new THREE.Mesh(new THREE.BoxGeometry(w*0.92,0.08,d*0.92), deskMat); apron.position.y=0.32; tg.add(apron);
      [[-1,-1],[-1,1],[1,-1],[1,1]].forEach(function(s){
        var leg=new THREE.Mesh(new THREE.BoxGeometry(0.07,0.34,0.07), darkMat);
        leg.position.set(s[0]*(w*0.42), 0.17, s[1]*(d*0.38)); tg.add(leg);
      });
      group.add(tg);
      registerFurniture(tag||("coffee-"+n+"-"+furnitureBoxes.length), n, cx, cz, w, d, 0);
    }

    function makeCouch(cx,cz,width,rot,leather){
      var c=new THREE.Group(); c.position.set(cx,y,cz); c.rotation.y=rot||0;
      var body = leather ? leatherMat : std(0xd9c4a8,{rough:0.78});
      var cush = leather ? leatherLite : std(0xe2d0b8,{rough:0.78});
      var cbase=new THREE.Mesh(new THREE.BoxGeometry(width,0.4,0.9), body); cbase.position.y=0.2; cbase.castShadow=true; c.add(cbase);
      var cback=new THREE.Mesh(new THREE.BoxGeometry(width,0.55,0.22), body); cback.position.set(0,0.55,-0.34); cback.castShadow=true; c.add(cback);
      [-1,1].forEach(function(s){ var arm=new THREE.Mesh(new THREE.BoxGeometry(0.22,0.55,0.9), body); arm.position.set(s*(width/2-0.11),0.35,0); arm.castShadow=true; c.add(arm); });
      var cushions=Math.max(2,Math.round(width/1.1));
      for(var i=0;i<cushions;i++){
        var cw=(width-0.3)/cushions;
        var cu=new THREE.Mesh(new THREE.BoxGeometry(cw*0.92,0.12,0.68), cush);
        cu.position.set(-width/2+0.15+cw*(i+0.5),0.46,0.04); c.add(cu);
      }
      group.add(c);
      registerFurniture("couch-"+n+"-"+furnitureBoxes.length, n, cx, cz, (width||2)+0.2, 1.05, rot||0);
    }

    function makeLoungeChair(cx,cz,rot,leather){
      var c=new THREE.Group(); c.position.set(cx,y,cz); c.rotation.y=rot||0;
      var body = leather ? leatherMat : std(0xd9c4a8,{rough:0.78});
      var seat=new THREE.Mesh(new THREE.BoxGeometry(0.72,0.16,0.7), body); seat.position.y=0.45; seat.castShadow=true; c.add(seat);
      var back=new THREE.Mesh(new THREE.BoxGeometry(0.72,0.62,0.16), body); back.position.set(0,0.75,-0.3); back.castShadow=true; c.add(back);
      [-0.33,0.33].forEach(function(a){ var arm=new THREE.Mesh(new THREE.BoxGeometry(0.1,0.3,0.62), body); arm.position.set(a,0.58,0.2); c.add(arm); });
      [-0.28,0.28].forEach(function(lx){[-0.28,0.28].forEach(function(lz){ var l=new THREE.Mesh(new THREE.CylinderGeometry(0.035,0.035,0.45,8), darkMat); l.position.set(lx,0.22,lz); c.add(l);});});
      group.add(c);
      registerFurniture("chair-"+n+"-"+furnitureBoxes.length, n, cx, cz, 0.85, 0.85, rot||0);
    }

    function makeRoundTable(cx,cz,r){
      r = r||0.45;
      var top=new THREE.Mesh(new THREE.CylinderGeometry(r,r,0.07,24), topMat); top.position.set(cx,y+0.46,cz); top.castShadow=true; group.add(top);
      var post=new THREE.Mesh(new THREE.CylinderGeometry(0.055,0.055,0.44,10), darkMat); post.position.set(cx,y+0.23,cz); group.add(post);
      var foot=new THREE.Mesh(new THREE.CylinderGeometry(Math.max(0.22,r*0.55), Math.max(0.26,r*0.6),0.05,16), darkMat); foot.position.set(cx,y+0.03,cz); group.add(foot);
      registerFurniture("round-"+n+"-"+furnitureBoxes.length, n, cx, cz, r*2.1, r*2.1, 0);
    }

    function plant(x,z){ var pg=new THREE.Group(); pg.position.set(x,y,z);
      var pot=new THREE.Mesh(new THREE.CylinderGeometry(0.28,0.22,0.4,16), potMat); pot.position.y=0.2; pot.castShadow=true; pg.add(pot);
      var trunk=new THREE.Mesh(new THREE.CylinderGeometry(0.05,0.06,0.35,8), std(0x7a5b3a,{rough:0.9})); trunk.position.y=0.55; pg.add(trunk);
      var ball=new THREE.Mesh(new THREE.SphereGeometry(0.42,16,12), leafMat); ball.position.y=0.95; ball.castShadow=true; pg.add(ball);
      group.add(pg); }

    function bookshelf(x,z,rot){
      var bg=new THREE.Group(); bg.position.set(x,y,z); bg.rotation.y=rot||0;
      var case_=new THREE.Mesh(new THREE.BoxGeometry(1.6,1.7,0.38), std(0x8b6844,{rough:0.75})); case_.position.y=0.85; case_.castShadow=true; bg.add(case_);
      var bookColors=[0xc45a3a,0x2f6b8a,0xd4a017,0x4a7c59,0x6b3f8a,0xb85c38];
      for(var row=0;row<3;row++){
        for(var b=0;b<5;b++){
          var bh=0.28+((row*3+b)%3)*0.06;
          var book=new THREE.Mesh(new THREE.BoxGeometry(0.22,bh,0.28), std(bookColors[(row*5+b)%bookColors.length],{rough:0.7}));
          book.position.set(-0.55+b*0.28, 0.28+row*0.52+bh/2, 0.02);
          bg.add(book);
        }
      }
      group.add(bg);
      registerFurniture("shelf-"+n+"-"+furnitureBoxes.length, n, x, z, 1.7, 0.45, rot||0);
    }

    function artPanel(x,z,rot,col){
      var ag=new THREE.Group(); ag.position.set(x,y+1.55,z); ag.rotation.y=rot||0;
      var frame=new THREE.Mesh(new THREE.BoxGeometry(1.35,1.05,0.08), std(0x4a3b32,{rough:0.55,metal:0.15})); ag.add(frame);
      var canvas=new THREE.Mesh(new THREE.PlaneGeometry(1.15,0.85), std(col||0xc4785a,{rough:0.85})); canvas.position.z=0.045; ag.add(canvas);
      group.add(ag);
    }

    function lamp(x,z){
      var lg=new THREE.Group(); lg.position.set(x,y,z);
      var base=new THREE.Mesh(new THREE.CylinderGeometry(0.16,0.2,0.08,12), darkMat); base.position.y=0.04; lg.add(base);
      var pole=new THREE.Mesh(new THREE.CylinderGeometry(0.03,0.03,1.15,8), darkMat); pole.position.y=0.62; lg.add(pole);
      var shade=new THREE.Mesh(new THREE.CylinderGeometry(0.22,0.28,0.28,16,1,true), std(0xf0d9b5,{rough:0.7,emissive:0xffc878,ei:0.55,transparent:true,opacity:0.92}));
      shade.position.y=1.28; lg.add(shade);
      var bulb=new THREE.PointLight(0xffc878, 0.35, 4.5, 2); bulb.position.y=1.2; lg.add(bulb);
      group.add(lg);
    }

    if(exec){
      buildExecutiveFloor(group, y, {
        makeDesk:makeDesk, makeCouch:makeCouch, makeLoungeChair:makeLoungeChair,
        makeGuestChair:makeGuestChair, makeCoffeeTable:makeCoffeeTable,
        makeRoundTable:makeRoundTable, plant:plant, bookshelf:bookshelf,
        artPanel:artPanel, lamp:lamp, darkMat:darkMat, deskMat:deskMat,
        topMat:topMat, frameMat:std(0x4a3b32,{rough:0.5,metal:0.2}),
        wallMat:std(0xe8dcc8,{rough:0.92}), frostMat:std(0xe8d4b8,{transparent:true,opacity:0.42,rough:0.28,metal:0.04})
      });
      return;
    }

    /* ---- F1–F3 realistic layout ----
       Left: break lounge (rug + sofas facing a coffee table).
       Center: clear aisle (AISLE_X) for walking.
       Right: tidy 3×2 desk pods; elev corridor (x≥4.9) kept clear. */

    // rug only under the lounge seating group
    var rugPalette = {1:0xc4785a, 2:0x6b8f71, 3:0x4a5f8a};
    var rug = new THREE.Mesh(new THREE.BoxGeometry(5.0, 0.03, 4.6), std(rugPalette[n]||0xc4785a,{rough:1}));
    rug.position.set(-3.7, y+0.035, -1.9); rug.receiveShadow=true; group.add(rug);

    // desk pods — 2 cols with ~desk-width aisle; elev corridor (x≥4.9) kept clear
    DESKS_Z.forEach(function(z){
      DESKS_X.forEach(function(x){ makeDesk(x, z, DESK_W, 0); });
    });

    // break-room sofas face each other across a proper rectangular coffee table
    makeCouch(-3.7, -4.0, 3.6, 0, false);                 // back wall, faces +Z
    makeCouch(-5.85, -2.0, 2.6, Math.PI/2, false);         // left wall, faces +X
    makeLoungeChair(-4.85, -0.35, Math.PI, false);         // faces -Z toward sofas
    makeLoungeChair(-2.55, -0.35, Math.PI, false);
    makeCoffeeTable(-3.7, -2.15, 1.15, 0.60, "coffee-f"+n);

    // plants in corners / by windows — never in the elev shaft
    plant(-6.15, -4.15);   // back-left corner
    plant(-6.15,  4.05);   // front-left window
    plant( 6.25,  4.05);   // front-right window
    plant( 1.2,  -4.15);   // back wall near aisle

    // bookshelf flush to left interior wall (case depth 0.38 → center ≈ -6.35)
    bookshelf(-6.35, 0.85, Math.PI/2);
    artPanel(-1.4, -4.58, 0, n===2 ? 0x4a8f7a : (n===3 ? 0x9159FE : 0xc45a3a));
    artPanel( 2.6, -4.58, 0, n===1 ? 0xd4a017 : 0x2f6b8a);
    // floor lamp only by lounge sofas — no desk/chair lamps on F1–F3
    lamp(-5.15, -3.35);

    // framed art over the back sofa (replaces large brown screen panel)
    artPanel(-3.7, -4.58, 0, n===1 ? 0xc4785a : (n===2 ? 0x4a8f7a : 0x9159FE));
  }

  function buildExecutiveFloor(group, y, fx){
    var wallH = 2.15;
    var wallMat = fx.wallMat;
    var frameMat = fx.frameMat;
    var frostMat = fx.frostMat;

    // Helper: axis-aligned room with a door gap on one wall.
    // doorWall: 'e'|'w'|'n'|'s'  (east=+X, west=-X, north=-Z, south=+Z)
    function officeRoom(spec){
      var cx=spec.cx, cz=spec.cz, w=spec.w, d=spec.d;
      var x0=cx-w/2, x1=cx+w/2, z0=cz-d/2, z1=cz+d/2;
      var doorWall=spec.doorWall, doorW=spec.doorW||1.05, doorOff=spec.doorOff||0;
      var t=0.10; // wall thickness

      function wallSeg(x,z,ww,dd){
        var m=new THREE.Mesh(new THREE.BoxGeometry(ww, wallH, dd), wallMat);
        m.position.set(x, y+wallH/2, z); m.castShadow=true; m.receiveShadow=true; group.add(m);
        var cap=new THREE.Mesh(new THREE.BoxGeometry(ww+0.04, 0.07, dd+0.04), frameMat);
        cap.position.set(x, y+wallH+0.02, z); group.add(cap);
      }

      // Build each of 4 walls; the door wall is split into two segments.
      function splitWall(along, a0, a1, fixed, isXWall){
        // along is the free axis range; door centered at mid+doorOff
        var mid = (a0+a1)/2 + doorOff;
        var gap0 = mid - doorW/2, gap1 = mid + doorW/2;
        var segs = [];
        if(gap0 - a0 > 0.15) segs.push([a0, gap0]);
        if(a1 - gap1 > 0.15) segs.push([gap1, a1]);
        segs.forEach(function(s){
          var len = s[1]-s[0], c = (s[0]+s[1])/2;
          if(isXWall) wallSeg(fixed, c, t, len);   // wall runs along Z
          else wallSeg(c, fixed, len, t);          // wall runs along X
        });
        // door frame uprights + lintel
        var thick = t+0.04;
        if(isXWall){
          [[gap0,fixed],[gap1,fixed]].forEach(function(p){
            var post=new THREE.Mesh(new THREE.BoxGeometry(thick, wallH, 0.08), frameMat);
            post.position.set(p[1], y+wallH/2, p[0]); group.add(post);
          });
          var lint=new THREE.Mesh(new THREE.BoxGeometry(thick, 0.1, doorW+0.1), frameMat);
          lint.position.set(fixed, y+wallH-0.05, mid); group.add(lint);
        } else {
          [[fixed,gap0],[fixed,gap1]].forEach(function(p){
            var post=new THREE.Mesh(new THREE.BoxGeometry(0.08, wallH, thick), frameMat);
            post.position.set(p[1], y+wallH/2, p[0]); group.add(post);
          });
          var lint2=new THREE.Mesh(new THREE.BoxGeometry(doorW+0.1, 0.1, thick), frameMat);
          lint2.position.set(mid, y+wallH-0.05, fixed); group.add(lint2);
        }
        // frosted door panel (slightly open feel)
        var door = new THREE.Mesh(new THREE.BoxGeometry(isXWall?t*0.6:doorW*0.92, wallH*0.88, isXWall?doorW*0.92:t*0.6), frostMat);
        door.position.set(isXWall?fixed:mid, y+wallH*0.45, isXWall?mid:fixed); group.add(door);
      }

      // north (-Z), south (+Z), west (-X), east (+X)
      if(doorWall==='n') splitWall('x', x0, x1, z0, false);
      else wallSeg(cx, z0, w, t);
      if(doorWall==='s') splitWall('x', x0, x1, z1, false);
      else wallSeg(cx, z1, w, t);
      if(doorWall==='w') splitWall('z', z0, z1, x0, true);
      else wallSeg(x0, cz, t, d);
      if(doorWall==='e') splitWall('z', z0, z1, x1, true);
      else wallSeg(x1, cz, t, d);

      // accent strip over door
      var strip = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.05, 0.04), std(spec.accent,{emissive:spec.accent,ei:0.75,rough:0.4}));
      if(doorWall==='e') strip.position.set(x1+0.04, y+1.7, cz+doorOff);
      else if(doorWall==='w') strip.position.set(x0-0.04, y+1.7, cz+doorOff);
      else if(doorWall==='n') strip.position.set(cx+doorOff, y+1.7, z0-0.04);
      else strip.position.set(cx+doorOff, y+1.7, z1+0.04);
      group.add(strip);

      // rug
      var rug = new THREE.Mesh(new THREE.BoxGeometry(w-0.5, 0.03, d-0.5), std(spec.rug||0xc4785a,{rough:1}));
      rug.position.set(cx, y+0.035, cz); rug.receiveShadow=true; group.add(rug);

      return {x0:x0,x1:x1,z0:z0,z1:z1,cx:cx,cz:cz};
    }

    /* ---- Veil PM office: rear-left (far from elev) ---- */
    var pm = officeRoom({
      cx:-4.15, cz:-2.55, w:4.6, d:3.5,
      doorWall:'e', doorOff:0.15, doorW:1.05,
      accent:0xFF6700, rug:0xd45a28
    });
    // desk against west wall, occupant faces +Z (into room / guest)
    fx.makeDesk(PM_DESK.x, PM_DESK.z, 2.1, PM_DESK.rot, "desk-pm");
    // guest chair opposite the desk (+Z side), facing the desk (-Z)
    fx.makeGuestChair(-4.90, -1.55, Math.PI, true, "guest-pm");
    // couch + coffee isolated on the east side of the office (away from desk)
    fx.makeCouch(-2.40, -1.35, 1.7, Math.PI, true);      // faces -Z toward coffee/desk
    fx.makeCoffeeTable(-2.40, -2.35, 0.85, 0.48, "coffee-pm");
    fx.lamp(-5.95, -3.95);
    fx.artPanel(-4.15, pm.z0+0.08, 0, 0xFF6700);

    /* ---- Token CEO office: front-left (still far from elev) ---- */
    var ceo = officeRoom({
      cx:-4.15, cz: 2.35, w:4.6, d:3.5,
      doorWall:'e', doorOff:-0.1, doorW:1.05,
      accent:0x00C972, rug:0x2a8a5a
    });
    fx.makeDesk(CEO_DESK.x, CEO_DESK.z, 2.1, CEO_DESK.rot, "desk-ceo");
    // guest chair on -Z side of desk (desk faces -Z), facing +Z toward desk
    fx.makeGuestChair(-4.90, 1.35, 0, true, "guest-ceo");
    // couch + coffee isolated on the east side of the office
    fx.makeCouch(-2.40, 1.25, 1.7, 0, true);             // faces +Z toward coffee/desk
    fx.makeCoffeeTable(-2.40, 2.25, 0.85, 0.48, "coffee-ceo");
    fx.lamp(-5.95, 3.85);
    fx.artPanel(-4.15, ceo.z1-0.08, Math.PI, 0x00C972);

    /* ---- Elevator lounge / conference: separate right-side zone ---- */
    // opaque low divider (no translucent brown panel) + framed art on corridor face
    var partition = new THREE.Mesh(new THREE.BoxGeometry(0.10, 1.35, 3.6), wallMat);
    partition.position.set(2.15, y+0.7, 0.35); partition.castShadow=true; group.add(partition);
    var pcap = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.08, 3.7), frameMat);
    pcap.position.set(2.15, y+1.4, 0.35); group.add(pcap);
    fx.artPanel(2.22, 0.35, Math.PI/2, 0xc4785a);

    var lrug = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.025, 3.0), std(0xc9a227,{rough:1}));
    lrug.position.set(4.35, y+0.035, 0.35); lrug.receiveShadow=true; group.add(lrug);
    fx.makeCouch(3.05, 0.35, 2.1, Math.PI/2, true);         // faces +X toward table
    fx.makeLoungeChair(5.45, -0.55, -Math.PI/2, true);
    fx.makeLoungeChair(5.45,  1.25, -Math.PI/2, true);
    fx.makeCoffeeTable(4.40, 0.35, 1.00, 0.55, "coffee-lounge");
    fx.lamp(3.15, -0.95);
    // shelf flush to right wall, forward of elev door (door at z≈-2.15)
    fx.bookshelf(6.35, 2.85, -Math.PI/2);
    fx.plant(6.25, 1.35);
    fx.plant(-6.15, 4.15);
    fx.artPanel(0.4, -4.58, 0, 0xd4a017);

    // corridor runner between offices and lounge
    var runner = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.02, 7.2), std(0xb08968,{rough:0.95}));
    runner.position.set(0.2, y+0.032, 0.0); runner.receiveShadow=true; group.add(runner);
  }

  function buildElevator(){
    // Opaque shaft, sliced per floor so the cutaway removes upper bands.
    var ascending = FLOORS.slice().sort(function(a,b){ return a.y-b.y; });
    var frameMat = std(0x4a3b32,{rough:0.5,metal:0.22});
    var shaftMat = std(0xd8c8b0,{rough:0.82});
    var doorMat  = std(0xc4b09a,{rough:0.45,metal:0.28});
    var cabMat   = std(0xe8dcc8,{rough:0.7});
    elevator.floorDoors = {};   // n -> {left,right,open}
    ascending.forEach(function(f, i){
      var group = floorGroups[f.n]; if(!group) return;
      var bottom = (i===0) ? 0 : f.y;
      var top = (i===ascending.length-1) ? BUILDING_H : ascending[i+1].y;
      var h = top - bottom; if(h <= 0.001) return;
      var cy = bottom + h/2;
      // opaque shaft walls (open on lobby/+Z face for the door)
      var back = new THREE.Mesh(new THREE.BoxGeometry(1.85,h,0.12), shaftMat);
      back.position.set(ELEV_X, cy, ELEV_Z-0.92); back.castShadow=true; group.add(back);
      var leftW = new THREE.Mesh(new THREE.BoxGeometry(0.12,h,1.85), shaftMat);
      leftW.position.set(ELEV_X-0.92, cy, ELEV_Z); leftW.castShadow=true; group.add(leftW);
      var rightW = new THREE.Mesh(new THREE.BoxGeometry(0.12,h,1.85), shaftMat);
      rightW.position.set(ELEV_X+0.92, cy, ELEV_Z); rightW.castShadow=true; group.add(rightW);
      // corner posts
      [[-0.92,-0.92],[0.92,-0.92],[-0.92,0.92],[0.92,0.92]].forEach(function(c){
        var p=new THREE.Mesh(new THREE.BoxGeometry(0.14,h,0.14), frameMat);
        p.position.set(ELEV_X+c[0],cy,ELEV_Z+c[1]); group.add(p);
      });
      // door frame / lintel / call button on lobby face
      var jambL = new THREE.Mesh(new THREE.BoxGeometry(0.12,2.05,0.14), frameMat);
      jambL.position.set(ELEV_X-0.72, f.y+1.05, ELEV_Z+0.93); group.add(jambL);
      var jambR = new THREE.Mesh(new THREE.BoxGeometry(0.12,2.05,0.14), frameMat);
      jambR.position.set(ELEV_X+0.72, f.y+1.05, ELEV_Z+0.93); group.add(jambR);
      var lintel = new THREE.Mesh(new THREE.BoxGeometry(1.56,0.12,0.16), frameMat);
      lintel.position.set(ELEV_X, f.y+2.10, ELEV_Z+0.93); group.add(lintel);
      var call = new THREE.Mesh(new THREE.BoxGeometry(0.22,0.3,0.06), std(0x3a2f28,{rough:0.4,metal:0.3}));
      call.position.set(ELEV_X+0.95, f.y+1.05, ELEV_Z+0.96); group.add(call);
      // sliding door pair (closed by default; animated in updateElevatorDoors)
      var leafW = 0.66, leafH = 1.95;
      var left = new THREE.Mesh(new THREE.BoxGeometry(leafW, leafH, 0.06), doorMat);
      left.position.set(ELEV_X - leafW/2, f.y+0.98, ELEV_Z+0.90); left.castShadow=true; group.add(left);
      var right = new THREE.Mesh(new THREE.BoxGeometry(leafW, leafH, 0.06), doorMat);
      right.position.set(ELEV_X + leafW/2, f.y+0.98, ELEV_Z+0.90); right.castShadow=true; group.add(right);
      var seam = new THREE.Mesh(new THREE.BoxGeometry(0.03, leafH*0.96, 0.02), frameMat);
      seam.position.set(ELEV_X, f.y+0.98, ELEV_Z+0.935); group.add(seam);
      elevator.floorDoors[f.n] = {
        left:left, right:right, seam:seam,
        closedXL: ELEV_X - leafW/2, closedXR: ELEV_X + leafW/2,
        openXL: ELEV_X - leafW/2 - 0.62, openXR: ELEV_X + leafW/2 + 0.62,
        open:0
      };
    });
    // moving cab: floor + opaque walls (hides rider)
    var cab = new THREE.Group(); cab.position.set(ELEV_X, BASE_Y, ELEV_Z); scene.add(cab);
    var plat = new THREE.Mesh(new THREE.BoxGeometry(1.55,0.12,1.55), std(0xd2b48c,{rough:0.65}));
    plat.position.y = 0; plat.castShadow=true; cab.add(plat);
    var cabBack = new THREE.Mesh(new THREE.BoxGeometry(1.5,2.15,0.08), cabMat);
    cabBack.position.set(0, 1.1, -0.72); cab.add(cabBack);
    var cabL = new THREE.Mesh(new THREE.BoxGeometry(0.08,2.15,1.4), cabMat);
    cabL.position.set(-0.72, 1.1, 0); cab.add(cabL);
    var cabR = new THREE.Mesh(new THREE.BoxGeometry(0.08,2.15,1.4), cabMat);
    cabR.position.set(0.72, 1.1, 0); cab.add(cabR);
    var cabCeil = new THREE.Mesh(new THREE.BoxGeometry(1.5,0.06,1.45), cabMat);
    cabCeil.position.set(0, 2.2, 0); cab.add(cabCeil);
    var cabLight = new THREE.PointLight(0xffe8c8, 0.55, 3.5, 2); cabLight.position.set(0,2.0,0); cab.add(cabLight);
    elevator.platform = cab;
    elevator.cab = cab;
    anim.push({ obj:cab, type:"elevator" });
  }

  function updateElevatorDoors(dt){
    var doors = elevator.floorDoors || {};
    var wantOpen = {};
    // open doors on the floor where a rider is boarding / alighting
    Object.keys(bots).forEach(function(name){
      var b=bots[name], v=b&&b.visit; if(!v) return;
      if(v.state==="toElev" || v.state==="toElevDown"){
        // approaching door — open home or F4
        var fl = (v.state==="toElevDown") ? 4 : (v.homeFloor||b.floor);
        wantOpen[fl] = true;
      }
      if(v.state==="ridingUp" && v.t < 0.35) wantOpen[v.homeFloor||b.floor] = true;
      if(v.state==="ridingUp" && v.t > v.dur - 0.4) wantOpen[4] = true;
      if(v.state==="ridingDown" && v.t < 0.35) wantOpen[4] = true;
      if(v.state==="ridingDown" && v.t > v.dur - 0.4) wantOpen[v.homeFloor||b.floor] = true;
      if(v.state==="toSuite" && v.pathIdx===0) wantOpen[4] = true;
    });
    Object.keys(doors).forEach(function(k){
      var d = doors[k];
      var target = wantOpen[k] ? 1 : 0;
      d.open += (target - d.open) * Math.min(1, dt * 4.5);
      var o = d.open;
      d.left.position.x  = d.closedXL + (d.openXL - d.closedXL) * o;
      d.right.position.x = d.closedXR + (d.openXR - d.closedXR) * o;
      if(d.seam) d.seam.visible = (o < 0.15);
    });
  }

  function setBotRidingVisible(name, riding){
    var o=botObjs[name]; if(!o) return;
    if(riding){
      o.group.visible = false;
      if(o.labelEl) o.labelEl.style.opacity = "0";
    } else {
      applyCutaway();
    }
  }

  /* ---------- bot placement / labels ---------- */
  function ensureBot(name){
    if(bots[name]) return bots[name];
    var r = ROSTER_BY_NAME[name] || { floor:4, color:"#777777", shape:"blob" };
    bots[name] = { name:name, id:null, ts:Date.now(), bot:name, status:"idle", step:"", color:r.color, shape:r.shape, floor:r.floor };
    return bots[name];
  }

  function chairOffset(rot, dist){
    // Chair sits on +localZ of the desk group; convert to world XZ.
    dist = dist==null ? 0.95 : dist;
    var r = rot||0;
    return { x: Math.sin(r)*dist, z: Math.cos(r)*dist };
  }

  function deskSlot(name, floor){
    var floorRoster = ROSTER.filter(function(r){ return r.floor===floor; }).map(function(r){ return r.name; });
    var idx = floorRoster.indexOf(name);
    if(idx < 0) idx = Object.keys(bots).filter(function(k){return bots[k].floor===floor;}).sort().indexOf(name);
    if(idx < 0) idx = 0;
    if(floor===4){
      // sit in the chair, not on the desktop
      if(name==="Token CEO"){ var o=chairOffset(CEO_DESK.rot); return { x:CEO_DESK.x+o.x, z:CEO_DESK.z+o.z, face: CEO_DESK.rot+Math.PI }; }
      if(name==="Veil PM"){ var p=chairOffset(PM_DESK.rot); return { x:PM_DESK.x+p.x, z:PM_DESK.z+p.z, face: PM_DESK.rot+Math.PI }; }
      var ls=LOUNGE_SEATS[idx%LOUNGE_SEATS.length];
      return { x:ls.x, z:ls.z, face:(typeof ls.face==="number"?ls.face:0) };
    }
    var cols = DESKS_X.length;
    var i = idx % (cols * DESKS_Z.length);
    var dx = DESKS_X[i % cols], dz = DESKS_Z[Math.floor(i / cols)];
    var off = chairOffset(0);
    // chair sits on +Z of desk; face −Z toward monitor
    return { x: dx+off.x, z: dz+off.z, face: Math.PI };
  }

  // Idle seats sit ON lounge couch cushions / lounge chairs (sit:1 → raise Y).
  var BREAK_SEATS = [
    // back wall couch — face into room (+Z)
    {x:-4.70,z:-3.92,sit:1,face:0},{x:-3.70,z:-3.92,sit:1,face:0},{x:-2.70,z:-3.92,sit:1,face:0},
    // left wall couch — face +X into room
    {x:-5.77,z:-2.70,sit:1,face:Math.PI/2},{x:-5.77,z:-2.00,sit:1,face:Math.PI/2},{x:-5.77,z:-1.30,sit:1,face:Math.PI/2},
    // lounge chairs facing sofas (−Z)
    {x:-4.85,z:-0.35,sit:1,face:Math.PI},{x:-2.55,z:-0.35,sit:1,face:Math.PI}
  ];

  function breakSlot(name, floor){
    // Large open lounge on the left / -Z side: 12 slots, 1.4-1.7 units apart,
    // so idle bots never stack on the same couch cushion.
    var floorRoster = Object.keys(bots).filter(function(k){
      var b=bots[k]; return b && b.floor===floor && !atDesk(b.status);
    }).sort();
    var idx = floorRoster.indexOf(name);
    if(idx < 0) idx = Math.abs(String(name).length) % BREAK_SEATS.length;
    if(floor===4){
      // leadership / visitors rest in the elevator lobby instead
      var ls=LOUNGE_SEATS[idx % LOUNGE_SEATS.length];
      return { x:ls.x, z:ls.z, sit:ls.sit, face:(typeof ls.face==="number"?ls.face:0) };
    }
    return BREAK_SEATS[idx % BREAK_SEATS.length];
  }

  function atDesk(status){
    return status==="working" || status==="waiting_user";
  }

  function isLeadership(name){
    return name==="Veil PM" || name==="Token CEO";
  }

  function effectiveFloor(b){
    return (b && b.visitFloor) ? b.visitFloor : (b ? b.floor : 4);
  }

  function botXYZ(name){
    var b=bots[name]; if(!b) return {x:0,y:FLOOR_Y[4],z:0,face:0};
    var y=FLOOR_Y[b.floor]||FLOOR_Y[4];
    var at = atDesk(b.status);
    var slot = at ? deskSlot(name, b.floor) : breakSlot(name, b.floor);
    // lounge/couch sitters perch on the cushion top (~0.52 above slab)
    if(!at && slot && slot.sit) y += 0.52;
    var face = (slot && typeof slot.face === "number") ? slot.face : 0;
    return { x:slot.x, y:y, z:slot.z, face:0 };  // idle bots face the front/camera
  }

  function placeBot(name){
    var b=bots[name]; if(!b) return;
    if(botObjs[name]){ repositionBot(name); return; }
    var p=botXYZ(name);

    var sh=makeShape(b.shape,b.color);
    var grp=new THREE.Group(); grp.name="bot:"+name; grp.userData.botName=name;
    grp.position.set(p.x,p.y,p.z); scene.add(grp);
    sh.group.position.y=0.02; grp.add(sh.group);
    var face = (typeof p.face === "number") ? p.face : 0;
    grp.rotation.y = face;
    var smats = sh.mats && sh.mats.length ? sh.mats.slice() : [];
    sh.group.traverse(function(c){ if(c.isMesh && c.material && smats.indexOf(c.material)<0) smats.push(c.material); });
    // subtle shadow disc
    var discOp = (b.color && isDarkHex(b.color)) ? 0.14 : 0.22;
    var disc=new THREE.Mesh(new THREE.CircleGeometry(0.46,24), new THREE.MeshBasicMaterial({color:0x000000,transparent:true,opacity:discOp}));
    disc.rotation.x=-Math.PI/2; disc.position.y=0.02; grp.add(disc);

    var lbl=document.createElement("div"); lbl.className="bot-label";
    document.getElementById("labels").appendChild(lbl);

    botObjs[name]={ group:grp, shapeGroup:sh.group, mats:smats, labelEl:lbl, baseY:p.y+0.55, floor:b.floor, fromGlb:false };
    anim.push({ obj:sh.group, type:"bot", name:name });
    applyCutaway();
    tryLoadBotGlb(name);
  }

  function repositionBot(name, force){
    var b=bots[name], o=botObjs[name]; if(!b||!o) return;
    if(b.visit && !force) return;   // visits drive the transform themselves
    var p=botXYZ(name);
    o.group.position.set(p.x,p.y,p.z);
    if(typeof p.face === "number") o.group.rotation.y = p.face;
    o.baseY=p.y+0.55;
    o.floor=b.floor;
  }

  function removeBotObj(name){
    var o=botObjs[name]; if(!o) return;
    if(focusedBot === name) clearFocus();
    scene.remove(o.group);
    if(o.labelEl && o.labelEl.parentNode) o.labelEl.parentNode.removeChild(o.labelEl);
    delete botObjs[name];
  }

  /* ---------- data ingest ---------- */
  function applyBot(name, patch){
    var b=ensureBot(name);
    if(patch.id!=null) b.id=patch.id;
    if(patch.ts!=null) b.ts=patch.ts;
    if(patch.bot!=null) b.bot=patch.bot;
    if(patch.status!=null) b.status=patch.status;
    if(patch.step!=null) b.step=patch.step;
    if(botObjs[name]) repositionBot(name);
    else placeBot(name);
    maybeStartVisit(name);
  }

  function ingestStatus(one){
    if(!one || !one.bot) return;
    applyBot(one.bot, one);
    pushEvent(one.bot, one.step||("status: "+(one.status||"")), one.ts);
    renderAll();
  }

  function clearBot(name){
    var b=bots[name]; if(!b) return;
    b.status="idle"; b.step=""; b.ts=Date.now();
    b.lastVisitSig=null;
    maybeStartVisit(name);
    pushEvent(name,"cleared → idle", Date.now());
    renderAll();
  }

  /* ---------- leadership visits (elevator state machine) ---------- */
  function lerp(a,b,t){ return a + (b-a)*t; }
  function smooth(t){ t=clamp(t,0,1); return t*t*(3-2*t); }
  function distXZ(a,b){ var dx=a.x-b.x, dz=a.z-b.z; return Math.sqrt(dx*dx+dz*dz); }
  function walkDuration(a,b){ return clamp(distXZ(a,b)/3.6, 0.75, 2.8); }

  // Route along the clear aisle so bots never clip desks/sofas.
  function elevPathFrom(from){
    var door = { x:ELEV_X, z:ELEV_DOOR_Z };
    var mid = { x:AISLE_X, z:ELEV_DOOR_Z };
    var path = [];
    // leave lounge/desk zone via center aisle first when far from it
    if(Math.abs(from.x - AISLE_X) > 0.8){
      path.push({ x:AISLE_X, z:from.z });
    }
    if(Math.abs((path.length?path[path.length-1].z:from.z) - ELEV_DOOR_Z) > 0.45 ||
       Math.abs((path.length?path[path.length-1].x:from.x) - AISLE_X) > 0.45){
      path.push(mid);
    }
    path.push(door);
    // drop near-duplicates
    var out=[], prev=from;
    path.forEach(function(p){
      if(distXZ(prev,p) > 0.35){ out.push(p); prev=p; }
    });
    if(!out.length) out.push(door);
    return out;
  }

  function suitePathFrom(from, suiteKey){
    var spot = SUITE_SPOT[suiteKey]||SUITE_SPOT.lounge;
    var path = [];
    // from elev door, skirt via lobby/aisle then into suite (avoid cutting desks)
    if(suiteKey==="pm"){
      path.push({ x:AISLE_X, z:ELEV_DOOR_Z });
      path.push({ x:AISLE_X, z:-1.4 });
      path.push(spot);
    } else if(suiteKey==="ceo"){
      path.push({ x:AISLE_X, z:ELEV_DOOR_Z });
      path.push({ x:AISLE_X, z:2.35 });
      path.push(spot);
    } else {
      path.push({ x:4.5, z:ELEV_DOOR_Z });
      path.push(spot);
    }
    var out=[], prev=from;
    path.forEach(function(p){
      if(distXZ(prev,p) > 0.35){ out.push(p); prev=p; }
    });
    if(!out.length) out.push(spot);
    return out;
  }

  function homePathFrom(from, home){
    var path = [];
    path.push({ x:AISLE_X, z:ELEV_DOOR_Z });
    if(Math.abs(home.x - AISLE_X) > 0.8){
      path.push({ x:AISLE_X, z:home.z });
    }
    path.push({ x:home.x, z:home.z });
    var out=[], prev=from;
    path.forEach(function(p){
      if(distXZ(prev,p) > 0.35){ out.push(p); prev=p; }
    });
    if(!out.length) out.push({ x:home.x, z:home.z });
    return out;
  }

  function beginPath(name, state, path, y){
    var b=bots[name], v=b&&b.visit; if(!v) return;
    v.path = path || [];
    v.pathIdx = 0;
    var target = v.path[0];
    if(!target) return;
    startWalk(name, state, target, y);
  }

  function advancePath(name, state, y){
    var b=bots[name], v=b&&b.visit; if(!v) return false;
    v.pathIdx = (v.pathIdx||0) + 1;
    if(v.path && v.pathIdx < v.path.length){
      startWalk(name, state, v.path[v.pathIdx], y);
      return true;
    }
    v.path=null; v.pathIdx=0;
    return false;
  }


  function visitIntent(b){
    if(!b || isLeadership(b.name) || b.floor>=4) return null;
    var status=String(b.status||"").toLowerCase();
    var text=String(b.step||"").toLowerCase();
    var bosses=/veil pm|token ceo|leadership/.test(text);
    if(status==="waiting_user"){
      if(!bosses) return null;
    } else if(status!=="working"){
      return null;
    }
    var signal = bosses || /report|alert|sendtoagent|priority|handoff|agent[- ]to[- ]agent/.test(text);
    if(!signal) return null;
    var suite = /veil pm/.test(text) ? "pm" : (/token ceo/.test(text) ? "ceo" : "lounge");
    return { suite:suite };
  }

  function visitSignature(b){ return String(b.status||"")+"|"+String(b.step||""); }

  function maybeStartVisit(name){
    var b=bots[name]; if(!b || isLeadership(name)) return;
    var intent=visitIntent(b);
    if(!intent){
      b.lastVisitSig=null;
      if(b.visit) requestReturn(name);
      return;
    }
    if(b.visit){
      // a more specific destination can retarget the trip while en route
      if(!b.visit.returning && b.visit.suite!==intent.suite && (b.visit.state==="toSuite" || b.visit.state==="lingering")){
        b.visit.suite=intent.suite;
        beginPath(name, "toSuite", suitePathFrom({x:botObjs[name].group.position.x,z:botObjs[name].group.position.z}, intent.suite), FLOOR_Y[4]);
      }
      return;
    }
    var sig=visitSignature(b);
    if(b.lastVisitSig===sig) return;   // don't loop on the same status row
    b.lastVisitSig=sig;
    startVisit(name, intent);
  }

  function homeSlotFor(b){
    var slot = atDesk(b.status) ? deskSlot(b.name, b.floor) : breakSlot(b.name, b.floor);
    var y = FLOOR_Y[b.floor]||BASE_Y;
    if(!atDesk(b.status) && slot && slot.sit) y += 0.52;
    return { x:slot.x, z:slot.z, y:y };
  }

  function startVisit(name, intent){
    var b=bots[name], o=botObjs[name]; if(!b||!o||b.visit) return;
    var homeY=FLOOR_Y[b.floor]||BASE_Y;
    var from={x:o.group.position.x, z:o.group.position.z};
    b.visit = {
      state:"toElev", t:0, dur:1,
      from:from, to:from, walkY:homeY,
      homeFloor:b.floor, homeY:homeY, suite:intent.suite,
      returning:false, rideY:homeY
    };
    b.visitFloor=null;
    beginPath(name, "toElev", elevPathFrom(from), homeY);
  }

  function startWalk(name, state, target, y){
    var b=bots[name], o=botObjs[name], v=b&&b.visit; if(!o||!v) return;
    v.state=state; v.t=0;
    v.from={x:o.group.position.x, z:o.group.position.z};
    v.to={x:target.x, z:target.z};
    v.dur=walkDuration(v.from, target);
    v.walkY=y;
  }

  function startRideDown(name){
    var b=bots[name], v=b&&b.visit; if(!v) return;
    v.returning=true;
    if(elevator.rider!==name && elevator.rider) return; // will retry on arrival
    var fromState=v.state;
    elevator.rider=name;
    v.state="ridingDown"; v.t=0;
    v.rideFromY = (fromState==="ridingUp" && v.rideY!=null) ? v.rideY : FLOOR_Y[4];
    var span=Math.max(0.1, Math.abs(v.rideFromY - v.homeY));
    v.dur=clamp(VISIT_RIDE_TIME*span/Math.max(0.1,(FLOOR_Y[4]-v.homeY)), 0.8, VISIT_RIDE_TIME);
  }

  function requestReturn(name){
    var b=bots[name], v=b&&b.visit; if(!v || v.returning) return;
    v.returning=true;
    if(v.state==="ridingUp"){
      startRideDown(name);
    } else if(v.state==="toSuite" || v.state==="lingering"){
      beginPath(name, "toElevDown", elevPathFrom({x:botObjs[name].group.position.x,z:botObjs[name].group.position.z}), FLOOR_Y[4]);
      b.visitFloor=4;
    } else if(v.state==="toElev"){
      beginPath(name, "toHome", homePathFrom({x:botObjs[name].group.position.x,z:botObjs[name].group.position.z}, homeSlotFor(b)), v.homeY);
    }
    // toElevDown / ridingDown / toHome already head home
  }

  function finishVisit(name){
    var b=bots[name]; if(!b||!b.visit) return;
    b.visit=null; b.visitFloor=null;
    if(elevator.rider===name) elevator.rider=null;
    repositionBot(name, true);
    applyCutaway();
  }

  function setBotPosition(name, x, y, z){
    var o=botObjs[name]; if(!o) return;
    var dx = x - o.group.position.x, dz = z - o.group.position.z;
    if(dx*dx + dz*dz > 1e-8){
      o.group.rotation.y = Math.atan2(dx, dz);
    }
    o.group.position.set(x, y, z);
  }

  function updateVisits(dt){
    Object.keys(botObjs).forEach(function(name){
      var b=bots[name], o=botObjs[name], v=b&&b.visit; if(!o||!v) return;
      v.t += dt;
      var p=smooth(v.t/Math.max(0.001,v.dur));

      if(v.state==="toElev"){
        setBotPosition(name, lerp(v.from.x,v.to.x,p), v.walkY, lerp(v.from.z,v.to.z,p));
        if(v.t>=v.dur){
          if(v.returning){
            beginPath(name,"toHome", homePathFrom({x:o.group.position.x,z:o.group.position.z}, homeSlotFor(b)), v.homeY);
          } else if(advancePath(name, "toElev", v.walkY)){
            /* next aisle waypoint */
          } else if(!elevator.rider){
            elevator.rider=name;
            v.state="ridingUp"; v.t=0; v.dur=VISIT_RIDE_TIME;
            v.rideFromY=v.homeY; v.rideY=v.homeY;
            b.visitFloor=4;
            applyCutaway();
          }
        }
      } else if(v.state==="ridingUp"){
        var ry=lerp(v.rideFromY, FLOOR_Y[4], p);
        v.rideY=ry;
        var zz=lerp(ELEV_DOOR_Z, ELEV_Z, clamp(p*4,0,1));
        setBotPosition(name, ELEV_X, ry+0.07, zz);
        if(elevator.platform){ elevator.platform.position.y=ry; elevator.lastY=ry; }
        // hide bot inside opaque cab once doors shut / cab occupied
        setBotRidingVisible(name, p > 0.12 && p < 0.92);
        if(v.t>=v.dur){
          setBotRidingVisible(name, false);
          b.visitFloor=4;
          applyCutaway();
          if(elevator.rider===name) elevator.rider=null;
          beginPath(name, "toSuite", suitePathFrom({x:ELEV_X,z:ELEV_DOOR_Z}, v.suite||"lounge"), FLOOR_Y[4]);
        }
        if(v.returning && v.state==="ridingUp") startRideDown(name);
      } else if(v.state==="toSuite"){
        setBotPosition(name, lerp(v.from.x,v.to.x,p), FLOOR_Y[4], lerp(v.from.z,v.to.z,p));
        if(v.t>=v.dur){
          if(advancePath(name, "toSuite", FLOOR_Y[4])){
            /* next suite waypoint */
          } else {
            v.state="lingering"; v.t=0; v.dur=VISIT_LINGER;
          }
        }
      } else if(v.state==="lingering"){
        setBotPosition(name, v.to.x, FLOOR_Y[4], v.to.z);
        if(v.t>=v.dur){
          v.returning=true;
          beginPath(name, "toElevDown", elevPathFrom({x:o.group.position.x,z:o.group.position.z}), FLOOR_Y[4]);
        }
      } else if(v.state==="toElevDown"){
        setBotPosition(name, lerp(v.from.x,v.to.x,p), FLOOR_Y[4], lerp(v.from.z,v.to.z,p));
        if(v.t>=v.dur){
          if(advancePath(name, "toElevDown", FLOOR_Y[4])){
            /* next waypoint to door */
          } else if(!elevator.rider){ startRideDown(name); }
        }
      } else if(v.state==="ridingDown"){
        var dy=lerp(v.rideFromY, v.homeY, p);
        v.rideY=dy;
        var dz=lerp(ELEV_Z, ELEV_DOOR_Z, clamp((p-0.78)/0.22,0,1));
        setBotPosition(name, ELEV_X, dy+0.07, dz);
        if(elevator.platform){ elevator.platform.position.y=dy; elevator.lastY=dy; }
        setBotRidingVisible(name, p > 0.12 && p < 0.88);
        if(v.t>=v.dur){
          setBotRidingVisible(name, false);
          if(elevator.rider===name) elevator.rider=null;
          b.visitFloor=null;
          applyCutaway();
          beginPath(name, "toHome", homePathFrom({x:ELEV_X,z:ELEV_DOOR_Z}, homeSlotFor(b)), v.homeY);
        }
      } else if(v.state==="toHome"){
        setBotPosition(name, lerp(v.from.x,v.to.x,p), v.walkY, lerp(v.from.z,v.to.z,p));
        if(v.t>=v.dur){
          if(advancePath(name, "toHome", v.walkY)){
            /* next home waypoint */
          } else {
            finishVisit(name);
          }
        }
      }
    });
  }

  /* ---------- activity feed ---------- */
  function pushEvent(bot, step, ts){
    events.unshift({ bot:bot, step:step||"", ts:ts||Date.now() });
    if(events.length>12) events.pop();
    renderFeed();
  }
  function renderFeed(){
    var el=document.getElementById("feed");
    el.innerHTML = events.map(function(e){
      return '<div class="ev"><time>'+hhmm(e.ts)+'</time><span><b>'+esc(e.bot)+'</b> · '+esc(e.step||"—")+'</span></div>';
    }).join("");
  }

  /* ---------- SVG avatar icons (match shape family) ---------- */
  function svgIcon(shape,color){
    // Paths match token_annihilator._bot_avatar_svg exactly.
    var c = color;
    var body = "";
    switch(shape){
      case "pumpkin": body='<ellipse cx="16" cy="18" rx="11" ry="9.5" fill="'+c+'"/><rect x="14.5" y="6" width="3" height="4" rx="1" fill="#6b4a2a"/>'; break;
      case "teardrop": body='<path d="M16 4 C24 14 24 21 16 28 C8 21 8 14 16 4 Z" fill="'+c+'"/>'; break;
      case "egg": body='<ellipse cx="16" cy="17" rx="9" ry="12" fill="'+c+'"/>'; break;
      case "cloud": body='<circle cx="11" cy="18" r="5.5" fill="'+c+'"/><circle cx="17" cy="15" r="7" fill="'+c+'"/><circle cx="23" cy="18" r="5" fill="'+c+'"/><rect x="9" y="18" width="16" height="6" rx="3" fill="'+c+'"/>'; break;
      case "flower": body='<circle cx="16" cy="10" r="4.5" fill="'+c+'"/><circle cx="16" cy="22" r="4.5" fill="'+c+'"/><circle cx="10" cy="16" r="4.5" fill="'+c+'"/><circle cx="22" cy="16" r="4.5" fill="'+c+'"/><circle cx="16" cy="16" r="3.2" fill="'+c+'"/>'; break;
      case "wedge": body='<path d="M16 5 L27 25 L5 25 Z" fill="'+c+'"/>'; break;
      case "sparkle": body='<path d="M16 3 L19 13 L29 16 L19 19 L16 29 L13 19 L3 16 L13 13 Z" fill="'+c+'"/>'; break;
      case "hex": body='<path d="M16 4 L27 10.5 L27 21.5 L16 28 L5 21.5 L5 10.5 Z" fill="'+c+'"/>'; break;
      default: body='<circle cx="16" cy="16" r="10" fill="'+c+'"/>';
    }
    return '<svg width="28" height="28" viewBox="0 0 32 32" xmlns="http://www.w3.org/2000/svg">'+body+'</svg>';
  }

  /* ---------- UI render ---------- */
  function counts(){
    var c={working:0,waiting:0,errors:0,resting:0};
    Object.keys(bots).forEach(function(k){ var s=bots[k].status;
      if(s==="working")c.working++; else if(s==="waiting_user")c.waiting++; else if(s==="error")c.errors++; else c.resting++; });
    return c;
  }

  function renderPill(){
    var c=counts();
    document.getElementById("c-working").textContent=c.working;
    document.getElementById("c-waiting").textContent=c.waiting;
    document.getElementById("c-errors").textContent=c.errors;
    document.getElementById("c-resting").textContent=c.resting;
  }

  function floorDots(n){
    var names=Object.keys(bots).filter(function(k){return bots[k].floor===n;});
    if(!names.length) return '<span class="dots"></span>';
    return '<span class="dots">'+names.map(function(k){
      var col=STATUS_COLOR[bots[k].status]||"#9aa3af";
      return '<i class="fdot" style="background:'+col+'" title="'+esc(k)+'"></i>';
    }).join("")+'</span>';
  }

  function renderFloors(){
    var el=document.getElementById("floorList");
    var allN = Object.keys(bots).length;
    var allBtn = '<button class="floor-btn'+(selectedFloor===0?" on":"")+'" data-f="0"><span class="fl">All</span><span class="nm">All floors</span><span class="ct">'+allN+'</span></button>';
    el.innerHTML = allBtn + FLOORS.map(function(f){
      var n=Object.keys(bots).filter(function(k){return bots[k].floor===f.n;}).length;
      return '<button class="floor-btn'+(f.n===selectedFloor?" on":"")+'" data-f="'+f.n+'"><span class="fl">F'+f.n+'</span><span class="nm">'+esc(f.name)+floorDots(f.n)+'</span><span class="ct">'+n+'</span></button>';
    }).join("");
  }

  function botRowHtml(k){
    var b=bots[k]; var sc=statusClass(b.status);
    var on = (focusedBot === b.name) ? " focused" : "";
    return '<div class="bot-row'+on+'" data-bot="'+esc(b.name)+'" role="button" tabindex="0"><div class="ic">'+svgIcon(b.shape,b.color)+'</div>'+
      '<div class="meta"><div class="nm">'+esc(b.name)+'</div>'+
      '<div class="st"><span class="chip '+sc+'">'+esc(b.status||"idle")+'</span><span style="font-size:10px;color:#8b95a3">'+esc(ago(b.ts))+'</span></div>'+
      (b.step?'<div class="step">'+esc(b.step)+'</div>':'')+'</div></div>';
  }

  function renderRight(){
    var f=FLOORS.filter(function(x){return x.n===selectedFloor;})[0];
    document.getElementById("floorName").textContent = (selectedFloor===0) ? "All floors" : (f?f.name:"");
    var list = (selectedFloor===0)
      ? Object.keys(bots)
      : Object.keys(bots).filter(function(k){return bots[k].floor===selectedFloor;});
    document.getElementById("floorCount").textContent=list.length+" bot"+(list.length===1?"":"s");
    var el=document.getElementById("botList");
    if(!list.length){ el.innerHTML='<div style="color:#9fb0c6;font-size:12px;padding:8px 4px">No bots on this floor.</div>'; return; }
    el.innerHTML = list.map(botRowHtml).join("");
  }

  function renderBuckets(){
    var waiting=[], finished=[], routines=[];
    Object.keys(bots).forEach(function(k){
      var b=bots[k], s=b.status||"idle";
      if(s==="waiting_user") waiting.push(k);
      else if(s==="done"||s==="error") finished.push(k);
      else if(s==="idle"||s==="resting") routines.push(k);
      // working stays on floor roster / pill
    });
    function fill(id, arr, empty){
      var el=document.getElementById(id); if(!el) return;
      el.innerHTML = arr.length ? arr.map(botRowHtml).join("") : '<div class="empty">'+empty+'</div>';
    }
    fill("waitList", waiting, "Nobody waiting");
    fill("finList", finished, "No finished jobs");
    fill("routList", routines, "No resting bots");
  }

  function renderAll(){ renderPill(); renderFloors(); renderRight(); renderBuckets(); }

  /* ---------- floor selection / dollhouse cutaway ---------- */
  function applyCutaway(){
    // Hide every floor group above the selected level (slab, furniture, walls,
    // window bands, glass, elevator shaft) so you look straight in from above.
    // selectedFloor===0 → All floors (full building).
    var cutTop = (selectedFloor === 0) ? 4 : selectedFloor;
    Object.keys(floorGroups).forEach(function(k){
      var n=parseInt(k,10);
      floorGroups[k].visible = (n <= cutTop);
    });
    // Roof when All or top floor is selected.
    if(roofGroup) roofGroup.visible = (selectedFloor===0 || selectedFloor===4);

    Object.keys(botObjs).forEach(function(name){
      var o=botObjs[name], b=bots[name]; if(!o||!b) return;
      var riding = b.visit && (b.visit.state==="ridingUp" || b.visit.state==="ridingDown");
      var ef=effectiveFloor(b);
      var above = (selectedFloor !== 0 && ef > selectedFloor);
      var on = (selectedFloor === 0 || ef === selectedFloor);
      // keep riders hidden inside the opaque cab
      o.group.visible = riding ? false : !above;
      var op = riding ? 0 : (above ? 0 : (on ? 1 : 0.3));
      if(o.mats) o.mats.forEach(function(m){
        if(!m) return;
        m.transparent = (op < 1);
        m.opacity = op;
        m.needsUpdate = true;
      });
      if(o.labelEl && (above || riding)) o.labelEl.style.opacity = "0";
    });
  }

  function floorFocusPoint(n){
    // All floors (n===0) → building center. Else → floor slab center at standing eye height.
    if(n === 0) return { x:0, y:BUILDING_H * 0.5, z:0 };
    var fy = FLOOR_Y[n];
    if(fy == null) fy = BASE_Y;
    return { x:0, y:fy + 1.2, z:0 };
  }

  function selectFloor(n){
    selectedFloor = n;
    applyCutaway();
    // Animate OrbitControls target to the floor center; keep camera offset so
    // wheel/pinch zoom (ortho camera.zoom) dollies toward that floor.
    desiredTarget = floorFocusPoint(n);
    renderFloors(); renderRight();
  }

  /* ---------- labels update (camera.project) ---------- */
  var _v=new THREE.Vector3();
  function updateLabels(){
    var w=stage.clientWidth, h=stage.clientHeight;
    Object.keys(botObjs).forEach(function(name){
      var o=botObjs[name], b=bots[name]; if(!b) return;
      _v.set(o.group.position.x, o.group.position.y+1.5, o.group.position.z);
      _v.project(camera);
      var behind = _v.z>1;
      var ef=effectiveFloor(b);
      var hidden = behind || (selectedFloor !== 0 && ef > selectedFloor);
      var x=Math.round(( _v.x*0.5+0.5)*w), y=Math.round((- _v.y*0.5+0.5)*h);
      var el=o.labelEl;
      if(hidden){ el.style.opacity="0"; return; }
      el.style.transform="translate(-50%,-100%) translate("+x+"px,"+y+"px)";
      // dim labels not on selected floor
      var dim = (selectedFloor !== 0 && ef!==selectedFloor);
      el.style.opacity = dim?"0.32":"1";
      var col=STATUS_COLOR[b.status]||"#9aa3af";
      el.innerHTML='<span class="dot" style="background:'+col+'"></span>'+esc(b.name);
    });
  }

  /* ---------- bot focus / follow ---------- */
  function botFocusPoint(name){
    var o = botObjs[name];
    if(!o || !o.group) return null;
    return {
      x: o.group.position.x,
      y: o.group.position.y + 0.62,
      z: o.group.position.z
    };
  }

  function ensureFocusRing(){
    if(focusRing) return focusRing;
    var geo = new THREE.RingGeometry(0.40, 0.62, 48);
    var mat = new THREE.MeshBasicMaterial({
      color: 0x8fb2ff, transparent: true, opacity: 0.9,
      side: THREE.DoubleSide, depthWrite: false
    });
    focusRing = new THREE.Mesh(geo, mat);
    focusRing.rotation.x = -Math.PI / 2;
    focusRing.position.y = 0.045;
    focusRing.name = "focus-ring";
    focusRing.renderOrder = 2;
    return focusRing;
  }

  function attachFocusRing(name){
    var ring = ensureFocusRing();
    if(ring.parent) ring.parent.remove(ring);
    var o = botObjs[name];
    if(!o) return;
    o.group.add(ring);
    ring.visible = true;
  }

  function detachFocusRing(){
    if(!focusRing) return;
    if(focusRing.parent) focusRing.parent.remove(focusRing);
    focusRing.visible = false;
  }

  function updateFocusChip(){
    var el = document.getElementById("focusChip");
    if(!el) return;
    if(!focusedBot || !bots[focusedBot]){
      el.classList.add("hide");
      el.textContent = "";
      return;
    }
    var b = bots[focusedBot];
    el.classList.remove("hide");
    el.innerHTML = '<span class="chip-dot" style="background:'+esc(b.color||"#8fb2ff")+'"></span>'+
      '<span class="chip-nm">'+esc(b.name)+'</span>'+
      '<span class="chip-st">'+esc(b.status||"idle")+'</span>'+
      '<span class="chip-hint">right-click / Esc to release</span>';
  }

  function clearFocus(){
    if(!focusedBot) return;
    focusedBot = null;
    focusEase = 1;
    focusPitchVel = 0;
    detachFocusRing();
    updateFocusChip();
    // refresh row highlight
    try { renderRight(); renderBuckets(); } catch(_){}
  }

  function focusBot(name){
    if(!name || !bots[name]) return;
    if(!botObjs[name]){ try { placeBot(name); } catch(_){} }
    if(!botObjs[name]) return;
    focusedBot = name;
    focusEase = 0;
    desiredTarget = null; // cancel floor pan — we drive the target
    camVelX = camVelZ = camYawVel = focusPitchVel = 0;
    // auto-switch to the bot's effective floor (cutaway so we can see them)
    var ef = effectiveFloor(bots[name]);
    if(ef && selectedFloor !== ef){
      selectedFloor = ef;
      applyCutaway();
      renderFloors();
      renderRight();
    } else {
      renderRight();
      renderBuckets();
    }
    attachFocusRing(name);
    updateFocusChip();
    // gentle zoom-in if very zoomed out
    if(camera && camera.zoom < 1.25){
      camera.zoom = clamp(camera.zoom * 1.2, 0.45, 2.6);
      camera.updateProjectionMatrix();
    }
  }

  function pickBotAt(clientX, clientY){
    if(!renderer || !camera) return null;
    var rect = renderer.domElement.getBoundingClientRect();
    var w = Math.max(1, rect.width), h = Math.max(1, rect.height);
    var ndc = new THREE.Vector2(
      ((clientX - rect.left) / w) * 2 - 1,
      -((clientY - rect.top) / h) * 2 + 1
    );
    var ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, camera);
    var meshes = [];
    Object.keys(botObjs).forEach(function(name){
      var o = botObjs[name];
      if(!o || !o.group || !o.group.visible) return;
      o.group.traverse(function(c){
        if(c.isMesh && c !== focusRing) meshes.push(c);
      });
    });
    if(!meshes.length) return null;
    var hits = ray.intersectObjects(meshes, false);
    for(var i=0;i<hits.length;i++){
      var obj = hits[i].object;
      while(obj){
        if(obj.userData && obj.userData.botName) return obj.userData.botName;
        obj = obj.parent;
      }
    }
    return null;
  }

  function updateBotFocus(dt, t){
    if(!focusedBot) return;
    var o = botObjs[focusedBot];
    var b = bots[focusedBot];
    if(!o || !b){ clearFocus(); return; }
    // keep cutaway on the bot's current floor as they ride the elevator
    var ef = effectiveFloor(b);
    if(ef && selectedFloor !== 0 && selectedFloor !== ef){
      selectedFloor = ef;
      applyCutaway();
      renderFloors();
    }
    var fp = botFocusPoint(focusedBot);
    if(!fp) return;
    // ease 0→1 after focus; hard-track once settled
    focusEase = Math.min(1, focusEase + dt * 1.8);
    var alpha = (focusEase < 1) ? (0.10 + 0.55 * focusEase) : 1.0;
    var ddx = (fp.x - controls.target.x) * alpha;
    var ddy = (fp.y - controls.target.y) * alpha;
    var ddz = (fp.z - controls.target.z) * alpha;
    controls.target.x += ddx;
    controls.target.y += ddy;
    controls.target.z += ddz;
    camera.position.x += ddx;
    camera.position.y += ddy;
    camera.position.z += ddz;
    // pulse ring
    if(focusRing && focusRing.parent){
      var pulse = 0.72 + 0.22 * Math.sin((t || 0) * 3.2);
      focusRing.material.opacity = pulse;
      focusRing.scale.setScalar(1 + 0.06 * Math.sin((t || 0) * 3.2));
    }
    updateFocusChip();
  }

  function installBotFocusControls(){
    var down = null;
    var el = renderer.domElement;
    el.addEventListener("pointerdown", function(e){
      if(e.button === 0) down = { x:e.clientX, y:e.clientY };
      if(e.button === 2){
        // right-click release (contextmenu also prevented)
        if(focusedBot) clearFocus();
      }
    });
    el.addEventListener("pointerup", function(e){
      if(e.button !== 0 || !down) return;
      var dist = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      down = null;
      if(dist > 6) return; // drag = orbit, not click
      var name = pickBotAt(e.clientX, e.clientY);
      if(name) focusBot(name);
      else if(focusedBot) clearFocus();
    });
    el.addEventListener("contextmenu", function(e){
      e.preventDefault();
    });
    // panel / queue rows
    document.addEventListener("click", function(e){
      var row = e.target.closest && e.target.closest(".bot-row[data-bot]");
      if(!row) return;
      var name = row.getAttribute("data-bot");
      if(name) focusBot(name);
    });
  }

  /* ---------- keyboard camera (WASD / arrows) ---------- */
  function keyFocusBlocked(){
    var el = document.activeElement;
    if(!el) return false;
    var tag = (el.tagName || "").toLowerCase();
    if(tag === "input" || tag === "textarea" || tag === "select" || tag === "button") return true;
    if(el.isContentEditable) return true;
    return false;
  }

  function keyDown(code){ return !!keyState[code]; }

  function clampTargetXZ(){
    var bx = CAM_BOUNDS.x, bz = CAM_BOUNDS.z;
    var tx = clamp(controls.target.x, -bx, bx);
    var tz = clamp(controls.target.z, -bz, bz);
    var dx = tx - controls.target.x;
    var dz = tz - controls.target.z;
    if(dx || dz){
      controls.target.x = tx;
      controls.target.z = tz;
      camera.position.x += dx;
      camera.position.z += dz;
    }
  }

  // Floor ladder: F1 → F2 → F3 → F4 → All. R/PageUp climb, F/PageDown descend.
  var FLOOR_NAV = [1, 2, 3, 4, 0];
  function stepFloor(dir){
    var idx = FLOOR_NAV.indexOf(selectedFloor);
    if(idx < 0) idx = 3;
    var next = FLOOR_NAV[clamp(idx + dir, 0, FLOOR_NAV.length - 1)];
    if(next !== selectedFloor) selectFloor(next);
  }

  function approachVel(cur, want, accel, dt){
    var d = want - cur;
    var step = accel * dt;
    if(Math.abs(d) <= step) return want;
    return cur + Math.sign(d) * step;
  }

  function updateKeyboardCamera(dt){
    if(!controls || !camera || keyFocusBlocked()){
      camVelX *= Math.max(0, 1 - CAM_DAMP * dt);
      camVelZ *= Math.max(0, 1 - CAM_DAMP * dt);
      camYawVel *= Math.max(0, 1 - CAM_YAW_DAMP * dt);
      focusPitchVel *= Math.max(0, 1 - CAM_YAW_DAMP * dt);
      return;
    }

    function approach(cur, want, accel){ return approachVel(cur, want, accel, dt); }

    var shift = keyDown("ShiftLeft") || keyDown("ShiftRight");

    // —— Focused: WASD/arrows orbit the bot (A/D yaw, W/S pitch); Q/E also yaw ——
    if(focusedBot){
      var yawIn = 0, pitchIn = 0;
      if(keyDown("KeyA") || keyDown("ArrowLeft") || keyDown("KeyQ")) yawIn += 1;
      if(keyDown("KeyD") || keyDown("ArrowRight") || keyDown("KeyE")) yawIn -= 1;
      if(keyDown("KeyW") || keyDown("ArrowUp")) pitchIn -= 1;  // toward top-down
      if(keyDown("KeyS") || keyDown("ArrowDown")) pitchIn += 1; // toward horizon
      var yawWant = yawIn * CAM_YAW_MAX * (shift ? 1.7 : 1.0);
      var pitchWant = pitchIn * CAM_YAW_MAX * 0.85 * (shift ? 1.5 : 1.0);
      if(yawIn === 0) camYawVel *= Math.max(0, 1 - CAM_YAW_DAMP * dt);
      else camYawVel = approach(camYawVel, yawWant, CAM_YAW_ACCEL);
      if(pitchIn === 0) focusPitchVel *= Math.max(0, 1 - CAM_YAW_DAMP * dt);
      else focusPitchVel = approach(focusPitchVel, pitchWant, CAM_YAW_ACCEL);
      camVelX = camVelZ = 0;
      if(Math.abs(camYawVel) > 0.0002 || Math.abs(focusPitchVel) > 0.0002){
        var offset = new THREE.Vector3().subVectors(camera.position, controls.target);
        var sph = new THREE.Spherical().setFromVector3(offset);
        sph.theta += camYawVel * dt;
        sph.phi += focusPitchVel * dt;
        sph.phi = clamp(sph.phi, controls.minPolarAngle, controls.maxPolarAngle);
        sph.makeSafe();
        offset.setFromSpherical(sph);
        camera.position.copy(controls.target).add(offset);
      }
      return;
    }

    // —— Free mode: pan on ground plane + Q/E yaw ——
    var forward = 0, strafe = 0, yaw = 0;
    if(keyDown("KeyW") || keyDown("ArrowUp")) forward += 1;
    if(keyDown("KeyS") || keyDown("ArrowDown")) forward -= 1;
    if(keyDown("KeyD") || keyDown("ArrowRight")) strafe += 1;
    if(keyDown("KeyA") || keyDown("ArrowLeft")) strafe -= 1;
    if(keyDown("KeyQ")) yaw += 1;
    if(keyDown("KeyE")) yaw -= 1;

    var speedMul = (shift ? 2.15 : 1.0) / Math.max(0.45, camera.zoom);

    var fx = controls.target.x - camera.position.x;
    var fz = controls.target.z - camera.position.z;
    var fl = Math.hypot(fx, fz) || 1;
    fx /= fl; fz /= fl;
    var rx = -fz, rz = fx;

    var wantX = (fx * forward + rx * strafe) * CAM_MAX_SPEED * speedMul;
    var wantZ = (fz * forward + rz * strafe) * CAM_MAX_SPEED * speedMul;
    var wantYaw = yaw * CAM_YAW_MAX * (shift ? 1.6 : 1.0);

    if(forward === 0 && strafe === 0){
      camVelX *= Math.max(0, 1 - CAM_DAMP * dt);
      camVelZ *= Math.max(0, 1 - CAM_DAMP * dt);
    } else {
      camVelX = approach(camVelX, wantX, CAM_ACCEL * speedMul);
      camVelZ = approach(camVelZ, wantZ, CAM_ACCEL * speedMul);
    }
    if(yaw === 0) camYawVel *= Math.max(0, 1 - CAM_YAW_DAMP * dt);
    else camYawVel = approach(camYawVel, wantYaw, CAM_YAW_ACCEL);
    focusPitchVel = 0;

    var moving = Math.abs(camVelX) + Math.abs(camVelZ) > 0.0005;
    var turning = Math.abs(camYawVel) > 0.0002;
    if(moving){
      if(desiredTarget){
        desiredTarget.x = controls.target.x + camVelX * dt;
        desiredTarget.z = controls.target.z + camVelZ * dt;
      }
      var mx = camVelX * dt, mz = camVelZ * dt;
      controls.target.x += mx;
      controls.target.z += mz;
      camera.position.x += mx;
      camera.position.z += mz;
      clampTargetXZ();
    }
    if(turning){
      var dx = camera.position.x - controls.target.x;
      var dy = camera.position.y - controls.target.y;
      var dz = camera.position.z - controls.target.z;
      var ang = Math.atan2(dx, dz);
      var rad = Math.hypot(dx, dz);
      ang += camYawVel * dt;
      camera.position.x = controls.target.x + Math.sin(ang) * rad;
      camera.position.z = controls.target.z + Math.cos(ang) * rad;
      camera.position.y = controls.target.y + dy;
    }
  }

  function onCamKeyDown(e){
    if(keyFocusBlocked()) return;
    var code = e.code;
    var handled = false;
    if(code === "KeyW" || code === "KeyA" || code === "KeyS" || code === "KeyD" ||
       code === "ArrowUp" || code === "ArrowDown" || code === "ArrowLeft" || code === "ArrowRight" ||
       code === "KeyQ" || code === "KeyE" || code === "ShiftLeft" || code === "ShiftRight"){
      keyState[code] = true;
      handled = true;
    }
    if(!e.repeat && code === "Escape" && focusedBot){
      clearFocus(); handled = true;
    }
    // floor step — reuse selectFloor (one-shot, ignore repeat)
    if(!e.repeat){
      if(code === "KeyR" || code === "PageUp"){ if(focusedBot) clearFocus(); stepFloor(1); handled = true; }
      if(code === "KeyF" || code === "PageDown"){ if(focusedBot) clearFocus(); stepFloor(-1); handled = true; }
    }
    if(handled) e.preventDefault();
  }
  function onCamKeyUp(e){
    if(e.code in keyState) keyState[e.code] = false;
  }

  function installKeyboardCamera(){
    window.addEventListener("keydown", onCamKeyDown, { passive:false });
    window.addEventListener("keyup", onCamKeyUp);
    window.addEventListener("blur", function(){ Object.keys(keyState).forEach(function(k){ keyState[k]=false; }); camVelX = camVelZ = camYawVel = 0; });
  }

  function showControlsHint(){
    var el = document.getElementById("hint");
    if(!el) return;
    el.textContent = "click a bot to focus · WASD pan (orbit when focused) · right-click / Esc releases · scroll zooms";
    el.classList.remove("fade");
    // force reflow so re-adding fade retriggers transition if navigated
    void el.offsetWidth;
    setTimeout(function(){ el.classList.add("fade"); }, 4800);
  }

  /* ---------- animation loop ---------- */
  function animate(){
    requestAnimationFrame(animate);
    var dt=Math.min(clock.getDelta(), 0.05);
    updateEastWalls(dt);
    var t=clock.elapsedTime;
    updateVisits(dt);
    updateElevatorDoors(dt);
    for(var i=0;i<anim.length;i++){
      var a=anim[i];
      if(a.type==="bot"){
        var b=bots[a.name]; if(!b) continue;
        var mood = statusToMood(b.status);
        var ph = t + i*0.37;
        // tip stays within ±8° so upright bots never tip over
        var TILT = 8 * Math.PI / 180;
        if(mood === "thinking"){
          a.obj.position.y = 0.02 + Math.sin(ph*2.6)*(b.visit?0.02:0.055);
          a.obj.rotation.x = Math.sin(ph*1.9)*TILT*0.75;
          a.obj.rotation.z = Math.cos(ph*1.7)*TILT*0.65;
          a.obj.rotation.y = Math.sin(ph*0.9)*0.12;
        } else if(mood === "happy"){
          a.obj.position.y = 0.02 + Math.abs(Math.sin(ph*3.4))*0.10;
          a.obj.rotation.x = Math.sin(ph*2.1)*TILT*0.35;
          a.obj.rotation.z = Math.sin(ph*3.4)*TILT*0.55;
          a.obj.rotation.y = Math.sin(ph*2.2)*0.14;
        } else {
          a.obj.position.y = 0.02 + Math.sin(ph*1.1)*0.02;
          a.obj.rotation.x = Math.sin(ph*0.7)*TILT*0.25;
          a.obj.rotation.z = Math.sin(ph*0.8)*TILT*0.35;
          a.obj.rotation.y = Math.sin(ph*0.55)*0.10;
        }
        // occasional blink — squash white pill eyes
        var lids = a.obj.userData && a.obj.userData.eyeLids;
        if(lids && lids.length){
          var blink = blinkAmount(a.obj.userData.blinkSeed || (i+1)*17.3, t);
          var sy = Math.max(0.12, 1 - blink * 0.88);
          for(var ei=0; ei<lids.length; ei++){
            lids[ei].scale.set(1 + blink*0.15, sy, 1);
          }
        }
      } else if(a.type==="elevator"){
        if(!elevator.rider){
          // no active ride: hover gently where the last ride parked
          var idleY = (elevator.lastY!=null?elevator.lastY:BASE_Y) + 0.12 + Math.sin(t*0.8)*0.06;
          a.obj.position.y += (idleY - a.obj.position.y) * Math.min(1, dt*2.0);
        }
        // keep the moving platform from floating above the cutaway ceiling
        var ceil = (selectedFloor === 0) ? BUILDING_H : (FLOOR_CEIL[selectedFloor] || BUILDING_H);
        a.obj.visible = (a.obj.position.y <= ceil + 0.3);
      }
    }
    updateBotFocus(dt, t);
    updateKeyboardCamera(dt);
    // smooth pan of OrbitControls target toward selected floor center; keep camera offset
    // (skipped while bot-focused — follow loop owns the target)
    if(desiredTarget != null && !focusedBot){
      var ddx = (desiredTarget.x - controls.target.x) * 0.12;
      var ddy = (desiredTarget.y - controls.target.y) * 0.12;
      var ddz = (desiredTarget.z - controls.target.z) * 0.12;
      if(Math.abs(ddx) + Math.abs(ddy) + Math.abs(ddz) < 0.008){
        ddx = desiredTarget.x - controls.target.x;
        ddy = desiredTarget.y - controls.target.y;
        ddz = desiredTarget.z - controls.target.z;
        desiredTarget = null;
      }
      controls.target.x += ddx; controls.target.y += ddy; controls.target.z += ddz;
      camera.position.x += ddx; camera.position.y += ddy; camera.position.z += ddz;
    }
    controls.update();
    renderer.render(scene,camera);
    updateLabels();
  }

  /* ---------- network ---------- */
  function loadJSON(){
    return fetch("/office/json",{headers:{Accept:"application/json"}})
      .then(function(r){ if(!r.ok) throw new Error("http "+r.status); return r.json(); })
      .then(function(data){
        var map=(data && data.bots)||{};
        Object.keys(map).forEach(function(k){
          var row=map[k]||{};
          var name=row.bot||k;
          applyBot(name, row);
        });
        // seed roster idle for any missing named bot
        ROSTER.forEach(function(r){ if(!bots[r.name]) ensureBot(r.name); });
      })
      .catch(function(){ /* keep office + waiting message */ });
  }

  function connectSSE(){
    try{
      var es=new EventSource("/office/events");
      es.addEventListener("status", function(e){ try{ ingestStatus(JSON.parse(e.data)); }catch(_){} });
      es.addEventListener("clear", function(e){ try{ var d=JSON.parse(e.data); clearBot(d.bot||d.name); }catch(_){} });
      es.onerror=function(){ /* browser auto-reconnects */ };
    }catch(_){}
  }

  /* ---------- boot ---------- */
  function boot(){
    furnitureBoxes = [];
    furnitureCollisions = [];
    initThree();

    // small debug hook for manual acceptance checks (no UI impact)
    window.office3dDebug = {
      send: function(name, status, step){ ingestStatus({ bot:name, status:status||"working", step:step||"", ts:Date.now() }); },
      clear: clearBot,
      selectFloor: selectFloor,
      bots: bots,
      elevator: elevator,
      floorY: FLOOR_Y,
      storey: STOREY,
      look: function(y, z){ desiredTarget = { x:controls.target.x, y:y, z:controls.target.z }; if(z){ camera.zoom=z; camera.updateProjectionMatrix(); } },
      focusFloor: function(n){ selectFloor(n); },
      floorFocus: floorFocusPoint,
      camera: camera, controls: controls,
      mood: statusToMood,
      collisions: function(){ return furnitureCollisions.slice(); },
      recheckCollisions: checkFurnitureCollisions,
      furniture: function(){ return furnitureBoxes.slice(); },
      botPos: function(name){ var o=botObjs[name]; return o?{x:o.group.position.x,y:o.group.position.y,z:o.group.position.z,visible:o.group.visible}:null; },
      botObjs: botObjs,
      remakeBot: function(name){
        var b=bots[name]; if(!b||!botObjs[name]) return false;
        var o=botObjs[name], face=o.group.rotation.y, p={x:o.group.position.x,y:o.group.position.y,z:o.group.position.z};
        o.group.remove(o.shapeGroup);
        var sh=makeShape(b.shape,b.color);
        sh.group.position.y=0.02; o.group.add(sh.group); o.shapeGroup=sh.group; o.mats=sh.mats; o.fromGlb=false;
        for(var i=0;i<anim.length;i++){ if(anim[i].name===name && anim[i].type==="bot"){ anim[i].obj=sh.group; break; } }
        o.group.rotation.y=face; o.group.position.set(p.x,p.y,p.z);
        tryLoadBotGlb(name);
        return true;
      },
      baseY: BASE_Y,
      keyState: keyState,
      stepFloor: stepFloor,
      camVel: function(){ return {x:camVelX,z:camVelZ,yaw:camYawVel,pitch:focusPitchVel}; },
      focusBot: focusBot,
      clearFocus: clearFocus,
      focusedBot: function(){ return focusedBot; },
      pickBotAt: pickBotAt
    };

    // seed roster first so desks always populated
    ROSTER.forEach(function(r){ ensureBot(r.name); });
    Object.keys(bots).forEach(placeBot);
    checkFurnitureCollisions();
    renderAll(); selectFloor(selectedFloor);

    loadJSON().then(function(){
      // (re)place any new bots that appeared from JSON
      Object.keys(bots).forEach(function(k){ if(!botObjs[k]) placeBot(k); else repositionBot(k); });
      renderAll(); selectFloor(selectedFloor);
    });
    connectSSE();

    document.getElementById("floorList").addEventListener("click", function(e){
      var btn=e.target.closest(".floor-btn");
      if(btn){ clearFocus(); selectFloor(+btn.getAttribute("data-f")); }
    });
    document.getElementById("zin").addEventListener("click", function(){ camera.zoom=clamp(camera.zoom*1.15,0.6,2.4); camera.updateProjectionMatrix(); });
    document.getElementById("zout").addEventListener("click", function(){ camera.zoom=clamp(camera.zoom/1.15,0.6,2.4); camera.updateProjectionMatrix(); });

    installKeyboardCamera();
    installBotFocusControls();
    showControlsHint();

    // refresh ages every 5s
    setInterval(function(){ renderRight(); }, 5000);

    // hide loader once first frame is up
    requestAnimationFrame(function(){ setTimeout(function(){ document.getElementById("loader").classList.add("hide"); }, 350); });
  }

  if(document.readyState==="loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
