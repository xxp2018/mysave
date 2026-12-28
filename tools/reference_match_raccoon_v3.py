import bpy, os
from mathutils import Vector
src=r'E:/download/raccoon_exact_reference_match_v2.blend'; out=r'E:/download/raccoon_exact_reference_match_final.blend'; out_dir=r'E:/download/raccoon_outputs'; os.makedirs(out_dir,exist_ok=True)
if bpy.data.filepath.lower()!=src.lower(): bpy.ops.wm.open_mainfile(filepath=src)
s=bpy.context.scene; s.render.engine='BLENDER_EEVEE'; s.render.resolution_x=900; s.render.resolution_y=1100; s.render.resolution_percentage=100; s.render.image_settings.file_format='PNG'; s.eevee.taa_render_samples=128; s.view_settings.look='Medium Contrast'
# Intermediate reference palette: warm brown fur, charcoal leather, red scarf, brass accents.
cols={'Hair_FurBody':(.22,.16,.12,1),'Hair_FurLight':(.43,.31,.21,1),'Hair_Mask':(.025,.016,.012,1),'Hair_TailDark':(.085,.050,.032,1),'Hair_TailLight':(.29,.18,.10,1),'Fur_FacePaint':(.30,.21,.14,1),'Fur_GreyBrown':(.19,.125,.085,1),'Fur_LightGrey':(.43,.31,.20,1),'Ear_Inner':(.18,.065,.045,1),'Cloth_Black':(.028,.024,.032,1),'Cloth_DarkGrey':(.020,.018,.025,1),'Cloth_Red':(.095,.009,.012,1),'Cloth_RedDark':(.040,.003,.005,1),'Cord_Red':(.075,.006,.008,1),'Armor_SteelBlack':(.028,.024,.034,1),'Boot_Leather':(.030,.014,.016,1),'Leather':(.032,.015,.018,1),'Glove':(.008,.006,.008,1),'Gold':(.55,.22,.06,1),'Steel':(.070,.045,.060,1),'Steel_Dark':(.020,.012,.018,1)}
for name,c in cols.items():
 m=bpy.data.materials.get(name)
 if not m or not m.use_nodes: continue
 for n in m.node_tree.nodes:
  if n.type=='BSDF_PRINCIPLED' and 'Base Color' in n.inputs: n.inputs['Base Color'].default_value=c
  if n.type=='BSDF_HAIR_PRINCIPLED' and 'Color' in n.inputs: n.inputs['Color'].default_value=c
# Scale objects about their current world centers.
def scale_obj(name,fac):
 o=bpy.data.objects.get(name)
 if not o:return
 pts=[o.matrix_world@v.co for v in o.data.vertices] if o.type=='MESH' else [o.matrix_world@p.position for p in o.data.points] if o.type=='CURVES' else []
 if not pts:return
 ctr=sum(pts,Vector())/len(pts); inv=o.matrix_world.inverted()
 if o.type=='MESH':
  for v in o.data.vertices:
   p=o.matrix_world@v.co; p=ctr+Vector((fac[0]*(p.x-ctr.x),fac[1]*(p.y-ctr.y),fac[2]*(p.z-ctr.z)));v.co=inv@p
  o.data.update()
 else:
  for pnt in o.data.points:
   p=o.matrix_world@pnt.position;p=ctr+Vector((fac[0]*(p.x-ctr.x),fac[1]*(p.y-ctr.y),fac[2]*(p.z-ctr.z)));pnt.position=inv@p
  o.data.update_tag()
# Reference has larger expressive eyes; increase eyeball/iris without changing head silhouette.
for n in ['Eye_Ball_L','Eye_Ball_R','Eye_IrisAmber_L','Eye_IrisAmber_R','Eye_IrisDark_L','Eye_IrisDark_R','Eye_Pupil_L','Eye_Pupil_R','Eye_HiBig_L','Eye_HiBig_R','Eye_HiSmall_L','Eye_HiSmall_R']:scale_obj(n,(1.10,1.10,1.10))
# Fluffier, fuller tail while preserving the already sharp taper.
ROOT=Vector((0,.204,.557)); A=Vector((0,.641,-.543)).normalized()
for n in ['Fur_TailDark','Fur_TailLight','Fur_TailTip']:
 o=bpy.data.objects[n]
 for p in o.data.points:
  q=p.position-ROOT;t=q.dot(A);perp=q-A*t;p.position=ROOT+A*(t*1.07)+perp*1.13;p.radius*=1.18
 o.data.update_tag()
for i in range(8):
 o=bpy.data.objects[f'Tail_Band_{i}']
 for v in o.data.vertices:
  p=o.matrix_world@v.co;q=p-ROOT;t=q.dot(A);perp=q-A*t;v.co=o.matrix_world.inverted()@(ROOT+A*(t*1.07)+perp*1.13)
 o.data.update()
# Studio backdrop/light like reference image.
if s.world and s.world.use_nodes:
 bg=s.world.node_tree.nodes['Background'];bg.inputs['Color'].default_value=(.30,.30,.33,1);bg.inputs['Strength'].default_value=.32
if bpy.data.objects.get('Studio_Cyclorama'):bpy.data.objects['Studio_Cyclorama'].hide_render=True
for name,energy in [('Finish_Key',780),('Finish_Fill',520),('Finish_Rim',520),('Light_Key',120),('Light_Fill',45),('Light_Back',30),('Light_RimL',35),('Light_RimR',30)]:
 o=bpy.data.objects.get(name)
 if o and o.type=='LIGHT':o.data.energy=energy
for o in list(bpy.data.objects):
 if o.type=='CAMERA':bpy.data.objects.remove(o,do_unlink=True)
def look(o,t):o.rotation_euler=(Vector(t)-o.location).to_track_quat('-Z','Y').to_euler()
def render(name,loc,t=(0,.04,.70)):
 d=bpy.data.cameras.new(name);c=bpy.data.objects.new(name,d);bpy.context.collection.objects.link(c);c.location=loc;d.lens=58;look(c,t);s.camera=c;s.render.filepath=os.path.join(out_dir,name+'.png');bpy.ops.render.render(write_still=True);bpy.data.objects.remove(c,do_unlink=True)
render('raccoon_reference_final_front',(0,-3.35,.80));render('raccoon_reference_final_side',(3.35,.25,.82),(0,.1,.70));render('raccoon_reference_final_back',(0,3.55,.86),(0,.12,.70))
d=bpy.data.cameras.new('Presentation_Camera_Reference_Final');c=bpy.data.objects.new('Presentation_Camera_Reference_Final',d);bpy.context.collection.objects.link(c);c.location=(0,-3.35,.80);d.lens=58;look(c,(0,.04,.70));s.camera=c;bpy.ops.wm.save_as_mainfile(filepath=out);print('OUT',out)