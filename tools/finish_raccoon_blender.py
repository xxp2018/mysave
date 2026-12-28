import bpy, math, os
from mathutils import Vector

src = r'E:/download/raccoon_exact.blend'
out_dir = r'E:/download/raccoon_outputs'
out_blend = r'E:/download/raccoon_exact_finished.blend'
os.makedirs(out_dir, exist_ok=True)

# Load source when run from command line
if bpy.data.filepath.lower() != src.lower():
    bpy.ops.wm.open_mainfile(filepath=src)

scene = bpy.context.scene
scene.render.engine = 'BLENDER_EEVEE'
scene.render.resolution_x = 700
scene.render.resolution_y = 900
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = 'PNG'
scene.render.film_transparent = False
scene.render.image_settings.color_mode = 'RGBA'
scene.view_settings.look = 'Medium High Contrast'

# Improve existing material response
for mat in bpy.data.materials:
    if mat.use_nodes:
        bsdf = mat.node_tree.nodes.get('Principled BSDF')
        if bsdf:
            if 'Roughness' in bsdf.inputs and bsdf.inputs['Roughness'].default_value == 0:
                bsdf.inputs['Roughness'].default_value = 0.45
            if 'Specular IOR Level' in bsdf.inputs:
                bsdf.inputs['Specular IOR Level'].default_value = 0.35

# Soft neutral studio world
scene.world.color = (0.16, 0.16, 0.18)
# Keep the cyclorama from occluding the rear camera; use the world as the clean studio backdrop.
if bpy.data.objects.get('Studio_Cyclorama'):
    bpy.data.objects['Studio_Cyclorama'].hide_render = True
if scene.world.use_nodes:
    bg = scene.world.node_tree.nodes.get('Background')
    if bg:
        bg.inputs['Color'].default_value = (0.16, 0.16, 0.18, 1)
        bg.inputs['Strength'].default_value = 0.28

# Remove old cameras if any
for o in list(bpy.data.objects):
    if o.type == 'CAMERA': bpy.data.objects.remove(o, do_unlink=True)

def look_at(obj, target):
    obj.rotation_euler = (Vector(target) - obj.location).to_track_quat('-Z','Y').to_euler()

def add_area(name, loc, energy, size, color):
    data = bpy.data.lights.new(name, 'AREA'); data.energy=energy; data.shape='DISK'; data.size=size; data.color=color
    o=bpy.data.objects.new(name,data); bpy.context.collection.objects.link(o); o.location=loc; look_at(o,(0,0,0.68)); return o

# Three-point studio lighting
add_area('Finish_Key', (-2.6,-3.2,3.5), 850, 3.2, (1.0,0.78,0.64))
add_area('Finish_Fill', (2.8,-1.5,2.2), 650, 2.8, (0.55,0.68,1.0))
add_area('Finish_Rim', (0.5,2.8,2.8), 1100, 2.4, (1.0,0.32,0.18))

# Add camera and render a view

def render_view(name, loc, target=(0,0.05,0.70), lens=58):
    cam_data=bpy.data.cameras.new(name); cam=bpy.data.objects.new(name,cam_data); bpy.context.collection.objects.link(cam)
    cam.location=loc; cam_data.lens=lens; cam_data.sensor_width=36; look_at(cam,target); scene.camera=cam
    scene.render.filepath=os.path.join(out_dir, name + '.png')
    bpy.ops.render.render(write_still=True)
    bpy.data.objects.remove(cam, do_unlink=True)

render_view('raccoon_ninja_front', (0,-3.15,0.78), (0,0.02,0.70), 60)
render_view('raccoon_ninja_side', (3.15,0.18,0.78), (0,0.08,0.70), 60)
render_view('raccoon_ninja_back', (0,3.25,0.80), (0,0.10,0.70), 60)

# Set viewport-friendly active camera for saved file
cam_data=bpy.data.cameras.new('Presentation_Camera'); cam=bpy.data.objects.new('Presentation_Camera',cam_data); bpy.context.collection.objects.link(cam)
cam.location=(0,-3.15,0.78); cam_data.lens=60; look_at(cam,(0,0.02,0.70)); scene.camera=cam
bpy.ops.wm.save_as_mainfile(filepath=out_blend)
print('FINISHED_BLEND', out_blend)
print('RENDER_DIR', out_dir)
