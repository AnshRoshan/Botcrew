"""Render the brand illustration; no workspace state or service calls.
Run from root: blender -b -t 2 -P scripts/design/render-crew-network.py
then convert the resulting PNG to WebP (see public/brand/README.md).
"""
import math
from pathlib import Path
import bpy
from mathutils import Vector

ROOT = Path(__file__).resolve().parents[2]
bpy.ops.object.select_all(action='SELECT')
bpy.ops.object.delete(use_global=False)
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.samples = 48
scene.cycles.use_denoising = False
scene.render.resolution_x = 1280
scene.render.resolution_y = 760
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = 'PNG'
scene.render.film_transparent = True
scene.render.image_settings.color_mode = 'RGBA'
scene.render.filepath = str(ROOT / 'public/brand/crew-network.png')
scene.world.color = (0.018, 0.018, 0.018)
scene.view_settings.view_transform = 'AgX'

def material(name, rgb, metal=0.0, rough=.32, glow=0):
    m = bpy.data.materials.new(name)
    m.diffuse_color = (*rgb, 1)
    m.use_nodes = True
    n = m.node_tree.nodes.get('Principled BSDF')
    n.inputs['Base Color'].default_value = (*rgb, 1)
    n.inputs['Metallic'].default_value = metal
    n.inputs['Roughness'].default_value = rough
    n.inputs['Emission Color'].default_value = (*rgb, 1)
    n.inputs['Emission Strength'].default_value = glow
    return m

graphite = material('Brushed graphite', (.041,.052,.072), .75, .25)
titanium = material('Titanium bevel', (.19,.24,.30), .85, .21)
ink = material('Obsidian', (.005,.009,.017), .42,.31)
moss = material('Coordinator · chartreuse', (.56,.93,.20), .38,.22, .65)
ivory = material('Soft white', (.76,.91,1), .3,.25, .85)
palette = [
    material('Agent · iris', (.26,.13,.96), .4,.24, .75),
    material('Agent · cyan', (.02,.65,1), .38,.22,.75),
    material('Agent · amber', (1,.35,.055), .38,.22,.7),
    material('Agent · rose', (1,.08,.42), .38,.22,.75),
]

def shade(obj, mat):
    obj.data.materials.append(mat)
    return obj

def bevel(obj, width=.08):
    b = obj.modifiers.new('Machined radius', 'BEVEL')
    b.width = width
    b.segments = 4
    obj.modifiers.new('Weighted normals', 'WEIGHTED_NORMAL')
    return obj

def box(name, xyz, dimensions, mat, radius=.075):
    bpy.ops.mesh.primitive_cube_add(size=1, location=xyz)
    obj = bpy.context.object
    obj.name = name
    obj.dimensions = dimensions
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    return shade(bevel(obj, radius), mat)

def ring(name, xyz, major, minor, mat):
    bpy.ops.mesh.primitive_torus_add(location=xyz, major_radius=major, minor_radius=minor, major_segments=64, minor_segments=12)
    obj = bpy.context.object
    obj.name = name
    for face in obj.data.polygons:
        face.use_smooth = True
    return shade(obj, mat)

def sphere(name, xyz, scale, mat):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=12, radius=1, location=xyz)
    obj = bpy.context.object
    obj.name = name
    obj.scale = scale
    for face in obj.data.polygons:
        face.use_smooth = True
    return shade(obj, mat)

def route(name, pts, thickness, mat):
    curve = bpy.data.curves.new(name, type='CURVE')
    curve.dimensions = '3D'
    curve.bevel_depth = thickness
    curve.bevel_resolution = 4
    spline = curve.splines.new('BEZIER')
    spline.bezier_points.add(len(pts)-1)
    for p, co in zip(spline.bezier_points, pts):
        p.co = co
        p.handle_left_type = p.handle_right_type = 'AUTO'
    obj = bpy.data.objects.new(name, curve)
    bpy.context.collection.objects.link(obj)
    return shade(obj, mat)

# Central coordinator and four individual specialist consoles.
# Solid stacked bodies, enamel, illuminated routing paths, real camera and lights.
box('Coordinator undercarriage',(0,0,.09),(2.22,2.22,.18),ink,.12)
box('Coordinator chassis',(0,0,.29),(2.12,2.12,.31),titanium,.13)
box('Coordinator seam',(0,0,.47),(2.03,2.03,.06),moss,.045)
box('Coordinator cap',(0,0,.61),(1.96,1.96,.24),graphite,.13)
ring('Coordinator socket',(0,0,.77),.65,.08,ink)
ring('Coordinator luminous ring',(0,0,.84),.60,.052,moss)
ring('Coordinator floating halo',(0,0,.98),.44,.022,ivory)
sphere('Coordinator lens',(0,0,.88),(.33,.33,.22),moss)
for i in range(4):
    a = math.pi/2*i
    sphere('Index mark',(math.cos(a)*.88,math.sin(a)*.88,.75),(.038,.038,.023),ivory)

positions = [(3.0,.45),(-.35,2.63),(-3,-.45),(.35,-2.63)]
for i, (x,y) in enumerate(positions):
    color = palette[i]
    norm = math.hypot(x,y)
    ux,uy = x/norm,y/norm
    p0 = (ux*.96,uy*.96,.48)
    p1 = (ux*1.43,uy*1.43,.15)
    p2 = (x-ux*.82,y-uy*.82,.15)
    p3 = (x-ux*.57,y-uy*.57,.29)
    route('Graphite conduit %d'%i,[p0,p1,p2,p3],.093,graphite)
    route('Optical signal %d'%i,[(px,py,pz+.06) for px,py,pz in (p0,p1,p2,p3)],.026,color)
    for k in [.36,.62,.80]:
        sphere('Signal bead %d'%i,(p1[0]+k*(p2[0]-p1[0]),p1[1]+k*(p2[1]-p1[1]),.236),(.045,.045,.045),ivory)
    box('Agent foundation %d'%i,(x,y,.07),(1.33,1.33,.14),ink,.09)
    box('Agent shell %d'%i,(x,y,.22),(1.28,1.28,.23),titanium,.08)
    box('Agent identity seam %d'%i,(x,y,.36),(1.20,1.20,.055),color,.035)
    box('Agent face %d'%i,(x,y,.47),(1.15,1.15,.18),graphite,.08)
    ring('Agent socket %d'%i,(x,y,.59),.34,.055,ink)
    ring('Agent role %d'%i,(x,y,.65),.29,.043,color)
    sphere('Agent center %d'%i,(x,y,.64),(.13,.13,.095),color)

# Local key/fill/rim only: transparent environment is composited over true black.
def point_at(obj, target):
    obj.rotation_euler = (Vector(target)-obj.location).to_track_quat('-Z','Y').to_euler()

def area(name, pos, energy, rgb, size):
    bpy.ops.object.light_add(type='AREA',location=pos)
    obj = bpy.context.object
    obj.name = name
    obj.data.energy=energy
    obj.data.color=rgb
    obj.data.shape='DISK'
    obj.data.size=size
    point_at(obj,(0,0,0))

area('Key',(1,-5,8),1600,(.79,.90,1),5)
area('Rim',(-4,5,6),2000,(.42,.69,1),4)
area('Warm edge',(5,4,4),1000,(1,.72,.45),3)
bpy.ops.object.camera_add(location=(7.8,-10.8,11.8))
cam=bpy.context.object
point_at(cam,(0,0,.25))
cam.data.type='ORTHO'
cam.data.ortho_scale=8.65
scene.camera=cam
bpy.ops.render.render(write_still=True)
