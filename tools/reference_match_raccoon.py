import bpy, math, os
from mathutils import Vector

src = r'E:/download/raccoon_exact_final_tailfix.blend'
out_blend = r'E:/download/raccoon_exact_reference_match.blend'
out_dir = r'E:/download/raccoon_outputs'
os.makedirs(out_dir, exist_ok=True)
if bpy.data.filepath.lower() != src.lower(): bpy.ops.wm.open_mainfile(filepath=src)
scene=bpy.context.scene
scene.render.engine='BLENDER_EEVEE'
scene.render.resolution_x=900
scene.render.resolution_y=1100
scene.render.resolution_percentage=100
scene.render.image_settings.file_format='PNG'
scene.eevee.taa_render_samples=96
scene.eevee.use_shadows=True

# ---------- REFERENCE PALETTE ----------
# Linear RGB values chosen to reproduce the uploaded reference under AgX.
colors={
    'Hair_FurBody':(0.28,0.23,0.21,1),     # warm gray-brown crown/body fur
    'Hair_FurLight':(0.56,0.47,0.38,1),    # cream cheek/ear rim fur
    'Hair_Mask':(0.038,0.027,0.024,1),      # charcoal eye mask
    'Hair_TailDark':(0.12,0.085,0.070,1),
    'Hair_TailLight':(0.34,0.27,0.21,1),
    'Fur_FacePaint':(0.42,0.34,0.29,1),
    'Fur_GreyBrown':(0.26,0.21,0.19,1),
    'Fur_LightGrey':(0.55,0.47,0.39,1),
    'Ear_Inner':(0.25,0.14,0.11,1),
    'Cloth_Black':(0.026,0.022,0.028,1),
    'Cloth_DarkGrey':(0.020,0.018,0.024,1),
    'Cloth_Red':(0.12,0.012,0.014,1),
    'Cloth_RedDark':(0.055,0.004,0.006,1),
    'Cord_Red':(0.095,0.009,0.010,1),
    'Armor_SteelBlack':(0.028,0.025,0.032,1),
    'Boot_Leather':(0.032,0.018,0.020,1),
    'Leather':(0.036,0.020,0.022,1),
    'Glove':(0.010,0.008,0.010,1),
    'Iris_Amber':(0.040,0.018,0.006,1),
    'Iris_Dark':(0.020,0.010,0.006,1),
    'Pupil':(0.004,0.003,0.003,1),
    'Gold':(0.70,0.30,0.12,1),
    'Steel':(0.11,0.08,0.085,1),
    'Steel_Dark':(0.026,0.018,0.022,1),
}
for name,col in colors.items():
    m=bpy.data.materials.get(name)
    if not m or not m.use_nodes: continue
    for n in m.node_tree.nodes:
        if n.type=='BSDF_PRINCIPLED' and 'Base Color' in n.inputs:
            n.inputs['Base Color'].default_value=col
            if 'Roughness' in n.inputs: n.inputs['Roughness'].default_value=0.62 if 'Cloth' in name or 'Leather' in name else 0.50
        if n.type=='BSDF_HAIR_PRINCIPLED' and 'Color' in n.inputs:
            n.inputs['Color'].default_value=col
            if 'Roughness' in n.inputs: n.inputs['Roughness'].default_value=0.58

# ---------- SHAPE PROPORTIONS ----------
def world_center(o):
    if o.type=='MESH':
        pts=[o.matrix_world@v.co for v in o.data.vertices]
    elif o.type=='CURVES':
        pts=[o.matrix_world@p.position for p in o.data.points]
    else: return o.location.copy()
    return sum(pts,Vector())/len(pts) if pts else o.location.copy()

def scale_about_world_center(o, fac):
    if o.type=='MESH':
        inv=o.matrix_world.inverted(); c=world_center(o)
        for v in o.data.vertices:
            p=o.matrix_world@v.co; p=c+Vector((fac[0]*(p.x-c.x),fac[1]*(p.y-c.y),fac[2]*(p.z-c.z))); v.co=inv@p
        o.data.update()
    elif o.type=='CURVES':
        inv=o.matrix_world.inverted(); c=world_center(o)
        for pnt in o.data.points:
            p=o.matrix_world@pnt.position; p=c+Vector((fac[0]*(p.x-c.x),fac[1]*(p.y-c.y),fac[2]*(p.z-c.z))); pnt.position=inv@p
        o.data.update_tag()

def scale_group(names, fac):
    for n in names:
        o=bpy.data.objects.get(n)
        if o: scale_about_world_center(o,fac)

# Uploaded reference has a broad, large head, compact torso and sturdy short limbs.
head_names=['Head_Base','Fur_Head','Fur_Cheek','Fur_Ear','Fur_EarEdge','Fur_MaskHair','Fur_White',
            'Ear_Inner_L','Ear_Inner_R','Ear_Outer_L','Ear_Outer_R','Eye_Ball_L','Eye_Ball_R',
            'Eye_IrisAmber_L','Eye_IrisAmber_R','Eye_IrisDark_L','Eye_IrisDark_R','Eye_Pupil_L','Eye_Pupil_R',
            'Eye_HiBig_L','Eye_HiBig_R','Eye_HiSmall_L','Eye_HiSmall_R','Eye_Lid_L','Eye_Lid_R','Nose',
            'Mouth_Philtrum','Mouth_Seam','Whisker_L_0','Whisker_L_1','Whisker_L_2','Whisker_R_0','Whisker_R_1','Whisker_R_2']
scale_group(head_names,(1.08,1.06,1.04))
body_names=['Body_Torso','Armor_Torso','Body_Arm_L','Body_Arm_R','Body_Leg_L','Body_Leg_R','Body_Foot_L','Body_Foot_R',
            'Boot_L','Boot_R','Boot_Shaft_L','Boot_Shaft_R','Boot_Sole_L','Boot_Sole_R','Boot_Toe_L','Boot_Toe_R',
            'Pants_Leg_L','Pants_Leg_R','Pants_Cuff_L','Pants_Cuff_R','Shin_Sock_L','Shin_Sock_R']
scale_group(body_names,(1.08,1.05,0.94))
# Slightly broader layered armor and cloth panels.
scale_group(['Scarf_Neck','Scarf_Fold_0','Scarf_Fold_1','Scarf_Fold_2','Belt_Band','Chest_Band_L','Chest_Band_R',
             'Skirt1_BK','Skirt1_FL','Skirt1_FR','Skirt2_BK','Skirt2_FL','Skirt2_FR'],(1.08,1.05,1.02))

# ---------- LARGE FLUFFY STRIPED TAIL ----------
ROOT=Vector((0.0,0.204,0.557)); A=Vector((0.0,0.641,-0.543)).normalized()
def tail_enlarge(o, radial=1.18, axial=1.10):
    if not o: return
    if o.type=='MESH':
        for v in o.data.vertices:
            p=o.matrix_world@v.co; q=p-ROOT; t=q.dot(A); perp=q-A*t; np=ROOT+A*(t*axial)+perp*radial; v.co=o.matrix_world.inverted()@np
        o.data.update()
    elif o.type=='CURVES':
        for pnt in o.data.points:
            p=o.matrix_world@pnt.position; q=p-ROOT; t=q.dot(A); perp=q-A*t; pnt.position=o.matrix_world.inverted()@(ROOT+A*(t*axial)+perp*radial); pnt.radius*=1.10
        o.data.update_tag()
for i in range(8): tail_enlarge(bpy.data.objects.get(f'Tail_Band_{i}'),1.18,1.08)
for n in ['Fur_TailDark','Fur_TailLight','Fur_TailTip']: tail_enlarge(bpy.data.objects.get(n),1.22,1.10)
# Increase overall fur strand radius modestly for the reference's plush silhouette.
for o in bpy.data.objects:
    if o.type=='CURVES' and o.name.startswith('Fur_'):
        for p in o.data.points: p.radius*=1.08
        o.data.update_tag()

# ---------- REFERENCE-LIKE STUDIO ----------
if scene.world and scene.world.use_nodes:
    bg=scene.world.node_tree.nodes.get('Background')
    if bg:
        bg.inputs['Color'].default_value=(0.34,0.34,0.38,1)
        bg.inputs['Strength'].default_value=0.40
if bpy.data.objects.get('Studio_Cyclorama'): bpy.data.objects['Studio_Cyclorama'].hide_render=True
# slightly brighter neutral key/fill while retaining warm rim
for name,energy in [('Finish_Key',1050),('Finish_Fill',780),('Finish_Rim',900)]:
    o=bpy.data.objects.get(name)
    if o and o.type=='LIGHT': o.data.energy=energy

# ---------- RENDER FRONT / SIDE / BACK ----------
for o in list(bpy.data.objects):
    if o.type=='CAMERA': bpy.data.objects.remove(o,do_unlink=True)
def look_at(o,t): o.rotation_euler=(Vector(t)-o.location).to_track_quat('-Z','Y').to_euler()
def render(name,loc,target=(0,0.05,0.70)):
    cd=bpy.data.cameras.new(name); c=bpy.data.objects.new(name,cd); bpy.context.collection.objects.link(c)
    c.location=loc; cd.lens=58; look_at(c,target); scene.camera=c
    scene.render.filepath=os.path.join(out_dir,name+'.png'); bpy.ops.render.render(write_still=True); bpy.data.objects.remove(c,do_unlink=True)
render('raccoon_reference_front',(0,-3.35,0.80),(0,0.03,0.70))
render('raccoon_reference_side',(3.35,0.25,0.82),(0,0.10,0.70))
render('raccoon_reference_back',(0,3.55,0.86),(0,0.12,0.70))
# Keep a presentation camera
cd=bpy.data.cameras.new('Presentation_Camera_Reference'); c=bpy.data.objects.new('Presentation_Camera_Reference',cd); bpy.context.collection.objects.link(c); c.location=(0,-3.35,0.80); cd.lens=58; look_at(c,(0,0.03,0.70)); scene.camera=c
bpy.ops.wm.save_as_mainfile(filepath=out_blend)
print('REFERENCE_MATCH_BLEND',out_blend)
print('HAIR_CURVES',sum(len(o.data.curves) for o in bpy.data.objects if o.type=='CURVES'))
