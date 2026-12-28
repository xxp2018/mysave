import bpy, math, random, os
from mathutils import Vector, Quaternion

src = r'E:/download/raccoon_exact_finished.blend'
out_dir = r'E:/download/raccoon_outputs'
out_blend = r'E:/download/raccoon_exact_final.blend'
os.makedirs(out_dir, exist_ok=True)
if bpy.data.filepath.lower() != src.lower():
    bpy.ops.wm.open_mainfile(filepath=src)

random.seed(7)
def lerp(a, b, t):
    return a + (b - a) * t
scene = bpy.context.scene
scene.render.engine = 'BLENDER_EEVEE'
scene.render.resolution_x = 900
scene.render.resolution_y = 1100
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = 'PNG'
scene.eevee.taa_render_samples = 96
scene.eevee.use_shadows = True

# ---------- HAIR CURVE ENHANCEMENT ----------
# Keep all original curve shapes and only add controlled strand-level detail:
# denser coverage around crowns, cheek edges and tail bands; subtly tapered tips.
density_multiplier = {
    'Fur_Head': 1.60,
    'Fur_Cheek': 1.75,
    'Fur_Ear': 1.55,
    'Fur_EarEdge': 1.85,
    'Fur_MaskHair': 1.40,
    'Fur_Body': 1.70,
    'Fur_White': 1.65,
    'Fur_TailDark': 1.55,
    'Fur_TailLight': 1.55,
    'Fur_TailTip': 1.60,
}
# Edge emphasis: slightly longer guard hairs on facial fringe and ear tips.
length_multiplier = {
    'Fur_Head': 1.08,
    'Fur_Cheek': 1.12,
    'Fur_Ear': 1.10,
    'Fur_EarEdge': 1.16,
    'Fur_MaskHair': 1.08,
    'Fur_Body': 1.10,
    'Fur_White': 1.12,
    'Fur_TailDark': 1.08,
    'Fur_TailLight': 1.08,
    'Fur_TailTip': 1.12,
}

report = {}
for ob in [o for o in bpy.data.objects if o.type == 'CURVES' and o.name in density_multiplier]:
    d = ob.data
    positions = [Vector(p.position) for p in d.points]
    radii = [p.radius for p in d.points]
    # infer per-curve point size from existing data
    n_curves = len(d.curves)
    n_pts = len(positions)
    if n_curves == 0 or n_pts % n_curves != 0:
        report[ob.name] = ('skipped_nonuniform', n_curves, n_pts)
        continue
    k = n_pts // n_curves
    lm = length_multiplier.get(ob.name, 1.0)
    mult = density_multiplier[ob.name]
    # Add interpolated strands between adjacent original root/tip pairs. This keeps volume
    # and silhouette stable while increasing fiber count and visual coverage.
    add_n = int(round(n_curves * (mult - 1.0)))
    if add_n <= 0:
        continue
    base_curves = [[positions[c*k + j] for j in range(k)] for c in range(n_curves)]
    base_radii = [[radii[c*k + j] for j in range(k)] for c in range(n_curves)]
    new_curves = []
    for i in range(add_n):
        a = random.randrange(n_curves)
        b = a
        # local blend with a nearby strand for natural clumping, not global uniform noise
        for _ in range(3):
            cand = max(0, min(n_curves - 1, a + random.randint(-8, 8)))
            if cand != a: b = cand; break
        t = random.uniform(0.20, 0.80)
        pts = []
        rads = []
        # root position: blend projected roots, then add tiny strand-level jitter
        for j in range(k):
            p = base_curves[a][j].lerp(base_curves[b][j], t * 0.55)
            if j > 0:
                # outward/fringe scatter grows toward tip; limited to keep silhouette coherent
                jitter = 0.0018 * (j / max(1, k-1)) ** 0.8
                p += Vector((random.uniform(-jitter, jitter), random.uniform(-jitter*0.55, jitter*0.55), random.uniform(-jitter, jitter)))
            pts.append(p)
        for j, r in enumerate(base_radii[a]):
            rads.append(r * lerp(1.04, 0.82, j / max(1, k-1)))
        new_curves.append((pts, rads))
    # append curves and points
    d.add_curves([k] * len(new_curves))
    total = n_curves + len(new_curves)
    idx = n_curves * k
    for pts, rads in new_curves:
        for p, r in zip(pts, rads):
            d.points[idx].position = p
            d.points[idx].radius = r
            idx += 1
    d.update_tag()
    report[ob.name] = ('enhanced', n_curves, len(new_curves), total)

print('HAIR_REPORT', report)

# ---------- CLOTH / LEATHER / ARMOR MATERIAL ENHANCEMENT ----------
# Add layered weave + fine bump + soft sheen; retain all original base colors.
def mat_nodes(mat):
    if not mat.use_nodes:
        mat.use_nodes = True
    nt = mat.node_tree
    bsdf = next((n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED'), None)
    return nt, bsdf

def add_noise_bump(mat, scale=95.0, strength=0.18, distance=0.018, detail=3.0):
    nt, bsdf = mat_nodes(mat)
    if not bsdf: return
    # connect existing noise bump if present, otherwise build one
    noise = next((n for n in nt.nodes if n.type == 'TEX_NOISE'), None)
    bump = next((n for n in nt.nodes if n.type == 'BUMP'), None)
    if noise:
        noise.inputs['Scale'].default_value = scale
        noise.inputs['Detail'].default_value = detail
        noise.inputs['Roughness'].default_value = 0.68
    else:
        tc = nt.nodes.new('ShaderNodeTexCoord'); tc.location=(-850,-80)
        noise = nt.nodes.new('ShaderNodeTexNoise'); noise.location=(-650,-80)
        noise.inputs['Scale'].default_value = scale
        noise.inputs['Detail'].default_value = detail
        noise.inputs['Roughness'].default_value = 0.68
        nt.links.new(tc.outputs['Generated'], noise.inputs['Vector'])
    if not bump:
        bump = nt.nodes.new('ShaderNodeBump'); bump.location=(-380,-80)
        bump.inputs['Strength'].default_value = strength
        bump.inputs['Distance'].default_value = distance
        nt.links.new(noise.outputs['Fac'], bump.inputs['Height'])
        nt.links.new(bump.outputs['Normal'], bsdf.inputs['Normal'])
    else:
        bump.inputs['Strength'].default_value = strength
        bump.inputs['Distance'].default_value = distance

cloth_cfg = {
    'Cloth_Black':      (68, 0.24, 0.022, 0.72),
    'Cloth_DarkGrey':   (72, 0.24, 0.022, 0.70),
    'Cloth_Red':        (74, 0.25, 0.020, 0.66),
    'Cloth_RedDark':    (76, 0.25, 0.022, 0.70),
    'Armor_SteelBlack': (120, 0.18, 0.012, 0.52),
    'Boot_Leather':     (90, 0.22, 0.020, 0.54),
    'Leather':          (88, 0.23, 0.020, 0.56),
    'Cord_Red':         (130, 0.16, 0.012, 0.72),
}
for name,(sc,st,di,rough) in cloth_cfg.items():
    if name in bpy.data.materials:
        mat = bpy.data.materials[name]
        add_noise_bump(mat, sc, st, di)
        nt, bsdf = mat_nodes(mat)
        if bsdf:
            if 'Roughness' in bsdf.inputs: bsdf.inputs['Roughness'].default_value = rough
            if 'Sheen Weight' in bsdf.inputs: bsdf.inputs['Sheen Weight'].default_value = 0.28
            if 'Sheen Roughness' in bsdf.inputs: bsdf.inputs['Sheen Roughness'].default_value = 0.55
            if 'Coat Weight' in bsdf.inputs and name in ('Cloth_Red','Cloth_RedDark'):
                bsdf.inputs['Coat Weight'].default_value = 0.08

# Add subtle cloth-fiber wave bump as a second layer for richer folds / texture.
def add_wave_bump(mat, scale=45.0, strength=0.10, distortion=2.5):
    nt, bsdf = mat_nodes(mat)
    if not bsdf: return
    tc = nt.nodes.new('ShaderNodeTexCoord'); tc.location=(-1100,-340)
    wave = nt.nodes.new('ShaderNodeTexWave'); wave.location=(-850,-340)
    wave.wave_type='BANDS'; wave.bands_direction='Z'
    wave.inputs['Scale'].default_value=scale
    wave.inputs['Distortion'].default_value=distortion
    wave.inputs['Detail'].default_value=2.0
    bump = nt.nodes.new('ShaderNodeBump'); bump.location=(-520,-300)
    bump.inputs['Strength'].default_value=strength
    bump.inputs['Distance'].default_value=0.016
    nt.links.new(tc.outputs['Generated'], wave.inputs['Vector'])
    nt.links.new(wave.outputs['Color'], bump.inputs['Height'])
    # combine with existing normal through a mix normal node if possible
    old = bsdf.inputs['Normal'].links[0].from_socket if bsdf.inputs['Normal'].is_linked else None
    if old:
        mix = nt.nodes.new('ShaderNodeMixRGB'); mix.blend_type='MIX'; mix.inputs['Fac'].default_value=0.35
        # use vector math normal mixing not ideal; use bump with normal input
        bump_n = nt.nodes.new('ShaderNodeBump'); bump_n.location=(-250,-310)
        bump_n.inputs['Strength'].default_value=1.0
        bump_n.inputs['Distance'].default_value=0.001
        nt.links.new(old, bump_n.inputs['Normal'])
        nt.links.new(bump.outputs['Normal'], bump_n.inputs['Height'])
        nt.links.new(bump_n.outputs['Normal'], bsdf.inputs['Normal'])

for name in ['Cloth_Black','Cloth_DarkGrey','Cloth_Red','Cloth_RedDark']:
    if name in bpy.data.materials:
        add_wave_bump(bpy.data.materials[name])

# Hair materials: slightly deeper micro-roughness and soft specular for more layered sheen.
for mat in bpy.data.materials:
    if mat.name.startswith('Hair_'):
        nt, bsdf = mat_nodes(mat)
        if bsdf:
            if 'Roughness' in bsdf.inputs: bsdf.inputs['Roughness'].default_value = 0.42
            if 'Specular IOR Level' in bsdf.inputs: bsdf.inputs['Specular IOR Level'].default_value = 0.52

# Ensure existing studio lights retained. No geometry / structural modifications.
# Set active camera if missing
if scene.camera is None:
    cam_data=bpy.data.cameras.new('Final_Presentation_Camera')
    cam=bpy.data.objects.new('Final_Presentation_Camera',cam_data); bpy.context.collection.objects.link(cam)
    cam.location=(0,-3.15,0.78); cam.data.lens=60
    cam.rotation_euler=(Vector((0,0.02,0.70))-cam.location).to_track_quat('-Z','Y').to_euler(); scene.camera=cam

scene.render.filepath = os.path.join(out_dir, 'raccoon_ninja_final_front.png')
# Render front, side, back using cameras
def look_at(o,t): o.rotation_euler=(Vector(t)-o.location).to_track_quat('-Z','Y').to_euler()
def render(name, loc, target, lens=60):
    cd=bpy.data.cameras.new(name); c=bpy.data.objects.new(name,cd); bpy.context.collection.objects.link(c)
    c.location=loc; cd.lens=lens; look_at(c,target); scene.camera=c
    scene.render.filepath=os.path.join(out_dir, name + '.png')
    bpy.ops.render.render(write_still=True)
    bpy.data.objects.remove(c, do_unlink=True)
render('raccoon_ninja_final_front', (0,-3.15,0.78), (0,0.02,0.70), 60)
render('raccoon_ninja_final_side', (3.15,0.18,0.78), (0,0.08,0.70), 60)
render('raccoon_ninja_final_back', (0,3.25,0.80), (0,0.10,0.70), 60)
# Restore a saved presentation camera
cd=bpy.data.cameras.new('Presentation_Camera_Final'); c=bpy.data.objects.new('Presentation_Camera_Final',cd); bpy.context.collection.objects.link(c)
c.location=(0,-3.15,0.78); cd.lens=60; look_at(c,(0,0.02,0.70)); scene.camera=c
bpy.ops.wm.save_as_mainfile(filepath=out_blend)
print('FINAL_BLEND', out_blend)
print('FINAL_IMAGES', out_dir)
print('FINAL_HAIR_TOTAL', sum(len(o.data.curves) for o in bpy.data.objects if o.type=='CURVES'))
