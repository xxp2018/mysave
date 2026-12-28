import bpy, os
from mathutils import Vector
src=r'E:/download/raccoon_exact_finished.blend'
out=r'E:/download/raccoon_outputs/raccoon_ninja_comparison.png'
bpy.ops.wm.open_mainfile(filepath=src)
scene=bpy.context.scene
scene.render.engine='BLENDER_EEVEE'
scene.render.resolution_x=1500
scene.render.resolution_y=500
scene.render.resolution_percentage=100
scene.render.image_settings.file_format='PNG'
scene.world.color=(0.16,0.16,0.18)
if scene.world.use_nodes:
    scene.world.node_tree.nodes['Background'].inputs['Color'].default_value=(0.16,0.16,0.18,1)
    scene.world.node_tree.nodes['Background'].inputs['Strength'].default_value=0.28
for o in bpy.data.objects:
    if o.type=='LIGHT' and o.name.startswith('Finish_'):
        o.hide_render=False
for o in bpy.data.objects:
    if o.type=='CAMERA': bpy.data.objects.remove(o,do_unlink=True)
def look_at(o,t): o.rotation_euler=(Vector(t)-o.location).to_track_quat('-Z','Y').to_euler()
def cam_view(name,loc,target=(0,0.05,0.70)):
    d=bpy.data.cameras.new(name); c=bpy.data.objects.new(name,d); bpy.context.collection.objects.link(c); c.location=loc; d.lens=60; look_at(c,target); return c
cams=[cam_view('CFront',(0,-3.15,0.78)),cam_view('CSide',(3.15,0.18,0.78)),cam_view('CBack',(0,3.25,0.80))]
# composite via compositor: render each with layer input not practical, instead render strip using three cameras sequentially with image editor unavailable.
# use a wide camera with three duplicated linked collections would alter layout; retain separate images as authoritative.
scene.camera=cams[0]; scene.render.filepath=out
bpy.ops.render.render(write_still=True)
print('Comparison base rendered; use the three authoritative view images.')
