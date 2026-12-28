import bpy, math, os
from mathutils import Vector

src = r'E:/download/raccoon_exact_final.blend'
out_blend = r'E:/download/raccoon_exact_final_tailfix.blend'
out_dir = r'E:/download/raccoon_outputs'
if bpy.data.filepath.lower() != src.lower():
    bpy.ops.wm.open_mainfile(filepath=src)

scene = bpy.context.scene
scene.render.engine = 'BLENDER_EEVEE'
scene.render.resolution_x = 1000
scene.render.resolution_y = 1200
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = 'PNG'
scene.eevee.taa_render_samples = 96

# Character tail is curved; use a shared axis from root (0,0.204,0.557) toward tip (0,0.464,0.332).
A = Vector((0.0, 0.641, -0.543)).normalized()
ROOT = Vector((0.0, 0.204, 0.557))
T0 = 0.10   # where taper begins
T1 = 0.535  # new pointed tip position along original axis
R = 0.012   # tip radius

def smoothstep(edge0, edge1, x):
    t = max(0.0, min(1.0, (x-edge0)/(edge1-edge0)))
    return t*t*(3-2*t)

def remap_point(p, is_tail_root_region=False):
    v = p - ROOT
    t = v.dot(A)
    perp = v - A*t
    if t <= T0:
        return p
    if t < T1:
        u = (t - T0)/(T1 - T0)
        # Natural curved tail taper: initial bulge stays, then strong but smooth narrowing to point
        scale = (1.0 - (1.0 - R) * (u ** 1.55))
        # Slightly extend the tip with a gentle upward curl to keep silhouette dynamic
        new_t = t + 0.015 * (u ** 2.2)
        return ROOT + A*new_t + perp*scale
    else:
        # points beyond new tip collapse smoothly to a narrow point
        u = (t - T1)/max(1e-5, (0.72 - T1))
        new_t = T1 + 0.015 * (1.0 if u>0 else 0) + 0.018*min(1.0,u**0.8)
        scale = R * max(0.05, 1.0 - 0.35*min(1.0,u))
        return ROOT + A*new_t + perp*scale

# Modify the eight solid tail band meshes: taper width/height toward tip, preserving UV/materials/topology.
for i in range(8):
    o = bpy.data.objects.get(f'Tail_Band_{i}')
    if not o: continue
    for v in o.data.vertices:
        p = o.matrix_world @ v.co
        np = remap_point(p)
        # convert back to local; matrix is identity in this asset, but keep robust
        v.co = o.matrix_world.inverted() @ np
    o.data.update()

# Taper all tail fur curves, using same axis and preserving each hair's internal curl.
for name in ['Fur_TailDark','Fur_TailLight','Fur_TailTip']:
    o = bpy.data.objects.get(name)
    if not o: continue
    d = o.data
    for pt in d.points:
        p = pt.position.copy()
        np = remap_point(p)
        pt.position = np
        # Shrink root/tip hair radius toward the pointed region so silhouette sharpens
        v = p - ROOT; t = v.dot(A)
        if t > T0:
            u = min(1.0, (t-T0)/(T1-T0))
            pt.radius = pt.radius * max(0.18, 1.0 - 0.82*(u**1.2))
    d.update_tag()

# Hair tip details: ensure longest strands naturally converge rather than look cut flat.
# Add a small bundle of fine terminal guard hairs at the tip for a crisp, organic point.
tip_ob = bpy.data.objects.get('Fur_TailTip')
if tip_ob:
    d = tip_ob.data
    import random
    random.seed(11)
    k = 4
    add_n = 360
    base_tip = ROOT + A * T1
    start = len(d.points)
    d.add_curves([k]*add_n)
    idx = start
    for j in range(add_n):
        # narrow cone of fine hairs arranged around the tip centerline
        ang = random.random()*math.tau
        spread = 0.002 + random.random()*0.010
        side = Vector((math.cos(ang), math.sin(ang), 0))
        # build tangential side vector perpendicular to axis
        side = side - A*side.dot(A)
        if side.length < 1e-5: side = Vector((1,0,0))
        side.normalize()
        p0 = base_tip - A*(0.025 + random.random()*0.055) + side*spread
        pts = [p0, p0 + A*0.02, p0 + A*0.045, base_tip + A*(0.020 + random.random()*0.030) + side*(spread*0.15)]
        for q in pts:
            d.points[idx].position = q
            d.points[idx].radius = 0.00035 * (1.0 - 0.5*pts.index(q)/3)
            idx += 1
    d.update_tag()

# Render three views, using existing studio lights/cameras approach
if scene.world and scene.world.use_nodes:
    scene.world.node_tree.nodes['Background'].inputs['Color'].default_value=(0.16,0.16,0.18,1)
    scene.world.node_tree.nodes['Background'].inputs['Strength'].default_value=0.28
for o in list(bpy.data.objects):
    if o.type=='CAMERA': bpy.data.objects.remove(o, do_unlink=True)
def look_at(o,t): o.rotation_euler=(Vector(t)-o.location).to_track_quat('-Z','Y').to_euler()
def render(name, loc, target, lens=60):
    cd=bpy.data.cameras.new(name); c=bpy.data.objects.new(name,cd); bpy.context.collection.objects.link(c)
    c.location=loc; cd.lens=lens; look_at(c,target); scene.camera=c
    scene.render.filepath=os.path.join(out_dir, name + '.png')
    bpy.ops.render.render(write_still=True)
    bpy.data.objects.remove(c, do_unlink=True)
render('raccoon_ninja_tailfix_front', (0,-3.15,0.78), (0,0.03,0.70), 58)
render('raccoon_ninja_tailfix_side', (3.15,0.28,0.82), (0,0.10,0.70), 58)
render('raccoon_ninja_tailfix_back', (0,3.35,0.84), (0,0.12,0.70), 58)
# camera
cd=bpy.data.cameras.new('Presentation_Camera_Final'); c=bpy.data.objects.new('Presentation_Camera_Final',cd); bpy.context.collection.objects.link(c)
c.location=(0,-3.15,0.78); cd.lens=58; look_at(c,(0,0.03,0.70)); scene.camera=c
bpy.ops.wm.save_as_mainfile(filepath=out_blend)
print('TAILFIX_BLEND', out_blend)
print('TAILFIX_IMAGES', out_dir)
print('TAIL_CURVES', [(n,len(bpy.data.objects[n].data.curves)) for n in ['Fur_TailDark','Fur_TailLight','Fur_TailTip']])
