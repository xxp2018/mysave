import bpy, os
from mathutils import Vector
src=r'E:/download/raccoon_exact_final_tailfix.blend'; out=r'E:/download/raccoon_exact_reference_match_v2.blend'; out_dir=r'E:/download/raccoon_outputs'; os.makedirs(out_dir,exist_ok=True)
if bpy.data.filepath.lower()!=src.lower(): bpy.ops.wm.open_mainfile(filepath=src)
s=bpy.context.scene; s.render.engine='BLENDER_EEVEE'; s.render.resolution_x=900; s.render.resolution_y=1100; s.render.resolution_percentage=100; s.render.image_settings.file_format='PNG'; s.eevee.taa_render_samples=96; s.view_settings.look='Medium Contrast'
# Reference colors, kept slightly darker to prevent blown highlights.
cols={'Hair_FurBody':(.14,.105,.09,1),'Hair_FurLight':(.30,.22,.16,1),'Hair_Mask':(.018,.012,.01,1),'Hair_TailDark':(.06,.035,.025,1),'Hair_TailLight':(.20,.12,.075,1),'Fur_FacePaint':(.22,.16,.11,1),'Fur_GreyBrown':(.13,.09,.07,1),'Fur_LightGrey':(.32,.23,.15,1),'Ear_Inner':(.12,.045,.035,1),'Cloth_Black':(.012,.010,.014,1),'Cloth_DarkGrey':(.009,.008,.012,1),'Cloth_Red':(.060,.004,.006,1),'Cloth_RedDark':(.025,.002,.003,1),'Cord_Red':(.045,.003,.004,1),'Armor_SteelBlack':(.016,.014,.020,1),'Boot_Leather':(.018,.008,.010,1),'Leather':(.020,.009,.011,1),'Glove':(.006,.004,.005,1),'Gold':(.42,.16,.045,1),'Steel':(.050,.032,.045,1),'Steel_Dark':(.012,.008,.012,1)}
for name,c in cols.items():
 m=bpy.data.materials.get(name)
 if not m or not m.use_nodes: continue
 for n in m.node_tree.nodes:
  if n.type=='BSDF_PRINCIPLED' and 'Base Color' in n.inputs: n.inputs['Base Color'].default_value=c
  if n.type=='BSDF_HAIR_PRINCIPLED' and 'Color' in n.inputs: n.inputs['Color'].default_value=c
# preserve original compact proportions; only modest head/torso corrections

def scale_obj(name,fac):
 o=bpy.data.objects.get(name)
 if not o: return
 if o.type=='MESH': pts=[o.matrix_world@v.co for v in o.data.vertices]
 elif o.type=='CURVES': pts=[o.matrix_world@p.position for p in o.data.points]
 else:return
 ctr=sum(pts,Vector())/len(pts); inv=o.matrix_world.inverted()
 if o.type=='MESH':
  for v in o.data.vertices:
   p=o.matrix_world@v.co; p=ctr+Vector((fac[0]*(p.x-ctr.x),fac[1]*(p.y-ctr.y),fac[2]*(p.z-ctr.z))); v.co=inv@p
  o.data.update()
 else:
  for pnt in o.data.points:
   p=o.matrix_world@pnt.position; p=ctr+Vector((fac[0]*(p.x-ctr.x),fac[1]*(p.y-ctr.y),fac[2]*(p.z-ctr.z))); pnt.position=inv@p
  o.data.update_tag()
# broad head, shorter sturdier body
for n in ['Head_Base','Fur_Head','Fur_Cheek','Fur_Ear','Fur_EarEdge','Fur_MaskHair','Fur_White','Ear_Inner_L','Ear_Inner_R','Ear_Outer_L','Ear_Outer_R','Eye_Ball_L','Eye_Ball_R','Eye_IrisAmber_L','Eye_IrisAmber_R','Eye_IrisDark_L','Eye_IrisDark_R','Eye_Pupil_L','Eye_Pupil_R','Eye_HiBig_L','Eye_HiBig_R','Eye_HiSmall_L','Eye_HiSmall_R','Eye_Lid_L','Eye_Lid_R','Nose','Mouth_Philtrum','Mouth_Seam','Whisker_L_0','Whisker_L_1','Whisker_L_2','Whisker_R_0','Whisker_R_1','Whisker_R_2']: scale_obj(n,(1.035,1.03,1.025))
for n in ['Body_Torso','Armor_Torso','Body_Arm_L','Body_Arm_R','Body_Leg_L','Body_Leg_R','Body_Foot_L','Body_Foot_R','Boot_L','Boot_R','Boot_Shaft_L','Boot_Shaft_R','Boot_Sole_L','Boot_Sole_R','Boot_Toe_L','Boot_Toe_R','Pants_Leg_L','Pants_Leg_R','Pants_Cuff_L','Pants_Cuff_R']: scale_obj(n,(1.03,1.02,.96))
# Make tail plush but pointed; preserve tailfix taper by mild global thickness only.
ROOT=Vector((0,.204,.557)); A=Vector((0,.641,-.543)).normalized()
for n in ['Fur_TailDark','Fur_TailLight','Fur_TailTip']:
 o=bpy.data.objects[n]
 for p in o.data.points:
  q=p.position-ROOT; t=q.dot(A); perp=q-A*t; p.position=ROOT+A*(t*1.025)+perp*1.04; p.radius*=1.03
 o.data.update_tag()
for i in range(8):
 o=bpy.data.objects[f'Tail_Band_{i}']
 for v in o.data.vertices:
  p=o.matrix_world@v.co; q=p-ROOT;t=q.dot(A);perp=q-A*t;v.co=o.matrix_world.inverted()@(ROOT+A*(t*1.025)+perp*1.04)
 o.data.update()
# avoid overexposure: neutral studio, moderate lights
if s.world and s.world.use_nodes:
 bg=s.world.node_tree.nodes['Background']; bg.inputs['Color'].default_value=(.16,.16,.18,1); bg.inputs['Strength'].default_value=.25
for name,energy in [('Finish_Key',500),('Finish_Fill',300),('Finish_Rim',350),('Light_Key',80),('Light_Fill',30),('Light_Back',20),('Light_RimL',25),('Light_RimR',20)]:
 o=bpy.data.objects.get(name)
 if o and o.type=='LIGHT': o.data.energy=energy
if bpy.data.objects.get('Studio_Cyclorama'): bpy.data.objects['Studio_Cyclorama'].hide_render=True
for o in list(bpy.data.objects):
 if o.type=='CAMERA': bpy.data.objects.remove(o,do_unlink=True)
def look(o,t): o.rotation_euler=(Vector(t)-o.location).to_track_quat('-Z','Y').to_euler()
def render(name,loc,t=(0,.04,.70)):
 d=bpy.data.cameras.new(name);c=bpy.data.objects.new(name,d);bpy.context.collection.objects.link(c);c.location=loc;d.lens=58;look(c,t);s.camera=c;s.render.filepath=os.path.join(out_dir,name+'.png');bpy.ops.render.render(write_still=True);bpy.data.objects.remove(c,do_unlink=True)
render('raccoon_reference_v2_front',(0,-3.35,.80));render('raccoon_reference_v2_side',(3.35,.25,.82),(0,.1,.70));render('raccoon_reference_v2_back',(0,3.55,.86),(0,.12,.70))
d=bpy.data.cameras.new('Presentation_Camera_Reference_V2');c=bpy.data.objects.new('Presentation_Camera_Reference_V2',d);bpy.context.collection.objects.link(c);c.location=(0,-3.35,.80);d.lens=58;look(c,(0,.04,.70));s.camera=c;bpy.ops.wm.save_as_mainfile(filepath=out);print('OUT',out)