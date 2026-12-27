"""Render a conceptual task handoff through a crew; no workspace state or service calls.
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
scene.cycles.samples = 40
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

# A chronological mission, not a network diagram: a brief enters, a crew handles
# the work, then scheduling and human review. The silhouettes are distinct.
def extrude_xz(name, outline, center, depth, mat, radius=.04):
    cx,cy,cz = center
    verts = [(cx+x, cy+dy, cz+z) for dy in (-depth/2,depth/2) for x,z in outline]
    n = len(outline)
    faces = [tuple(range(n-1,-1,-1)), tuple(range(n,n*2))]
    faces += [(i,(i+1)%n,(i+1)%n+n,i+n) for i in range(n)]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts,[],faces)
    mesh.update()
    obj = bpy.data.objects.new(name,mesh)
    bpy.context.collection.objects.link(obj)
    return shade(bevel(obj,radius),mat)

def disc(name, xyz, radius, depth, mat):
    bpy.ops.mesh.primitive_cylinder_add(vertices=64, radius=radius, depth=depth, location=xyz)
    obj=bpy.context.object
    obj.name=name
    obj.rotation_euler=(math.pi/2,0,0)
    return shade(bevel(obj,.035),mat)

def luminous_line(name, pts, mat, radius=.035):
    return route(name,pts,radius,mat)

# Physical timeline: a single path carries the task from left to right.
rail = [(-3.68,.06,.08),(-2.02,.06,.08),(-1.34,-.10,.08),
        (.18,-.13,.08),(1.46,-.10,.08),(2.20,.06,.08),(3.82,.06,.08)]
route('Satin titanium task track',rail,.13,titanium)
route('Purple brief segment',[(-3.68,.06,.18),(-2.02,.06,.18),(-1.34,-.10,.18)],.038,palette[0])
route('Blue crew segment',[(-1.34,-.10,.18),(.18,-.13,.18),(1.46,-.10,.18)],.038,palette[1])
route('Amber review segment',[(1.46,-.10,.18),(2.20,.06,.18),(3.82,.06,.18)],.038,palette[2])
for i,x in enumerate([-3.5,-1.5,1.55,3.65]):
    sphere('Task transfer bead', (x,.04,.24),(.073,.073,.073),ivory)

# Brief: a raised chat speech bubble with a real 3D tail and readable line glyphs.
bx=-2.87
box('Brief glass frame',(bx,.12,1.12),(1.62,.30,1.22),palette[0],.22)
box('Brief obsidian inset',(bx,-.055,1.12),(1.44,.11,1.04),ink,.15)
extrude_xz('Speech-tail',[(0,.12),(-.27,-.29),(-.46,.12)],(bx-.1,.12,.55),.25,palette[0],.04)
for j,length in enumerate([.87,1.04,.57]):
    box('Brief line',(bx-.49+length/2,-.134,1.37-.23*j),(length,.06,.07),ivory,.032)
box('Brief stand',(bx,.25,.32),(.70,.56,.22),graphite,.12)

# Crew: three distinct, tangible specialist figures with capsule heads and
# rounded shoulders, arranged in depth instead of on identical computer chips.
def agent(name,x,y,h,color):
    sphere(name+' lower body',(x,y,.46*h),(.34*h,.25*h,.38*h),graphite)
    sphere(name+' shoulders',(x,y,.64*h),(.41*h,.27*h,.20*h),color)
    box(name+' face housing',(x,y,.99*h),(.68*h,.57*h,.60*h),color,.16*h)
    box(name+' face visor',(x,y-.30*h,1.00*h),(.55*h,.08*h,.38*h),ink,.10*h)
    for off in [-.125,.125]:
        sphere(name+' eye',(x+off*h,y-.355*h,1.02*h),(.052*h,.026*h,.061*h),ivory)
    box(name+' collar',(x,y,.27*h),(.43*h,.31*h,.13*h),titanium,.06)
    return (x,y,.15)

agent('Violet specialist',-.79,.23,1.12,palette[0])
agent('Cyan specialist',.04,.48,1.42,palette[1])
agent('Rose specialist',.84,-.02,1.02,palette[3])
# Pass the task as a separate luminous capsule along the foreground of the crew.
route('Crew handoff track',[(-1.37,-.55,.35),(-.64,-.55,.35),(.53,-.55,.35),(1.38,-.41,.36)],.03,palette[1])
sphere('Handoff task capsule',(.38,-.55,.35),(.19,.11,.105),ivory)

# Schedule: a physical clock, contrasting with the approval gate.
cx=2.52
disc('Clock brass rim',(cx,.16,1.14),.66,.28,palette[2])
disc('Clock face',(cx,-.025,1.14),.54,.09,ink)
for i in range(12):
    a=math.pi*i/6
    rr=.44
    sphere('Clock index',(cx+math.sin(a)*rr,-.087,1.14+math.cos(a)*rr),(.032,.02,.032),ivory)
luminous_line('Clock hour hand',[(cx,-.108,1.14),(cx-.15,-.108,1.35)],palette[2],.035)
luminous_line('Clock minute hand',[(cx,-.108,1.14),(cx+.26,-.108,1.29)],ivory,.024)
sphere('Clock pin',(cx,-.12,1.14),(.055,.025,.055),palette[2])
box('Clock stand',(cx,.17,.36),(.68,.44,.18),graphite,.09)

# Review: an upright shield, with a raised check that indicates the role of
# review in the conceptual story, never a claim of any approved workspace action.
outline=[(-.47,.42),(0,.55),(.47,.42),(.48,-.03),(.32,-.36),(0,-.55),(-.32,-.36),(-.48,-.03)]
sx=3.62
extrude_xz('Review shield border',outline,(sx,-.15,.91),.22,moss,.055)
extrude_xz('Shield inset',[(x*.82,z*.82) for x,z in outline],(sx,-.292,.91),.07,ink,.035)
luminous_line('Review check',[(sx-.23,-.353,.91),(sx-.065,-.353,.75),(sx+.25,-.353,1.12)],moss,.047)
box('Shield stand',(sx,-.12,.26),(.57,.40,.15),graphite,.07)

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
bpy.ops.object.camera_add(location=(2.8,-12.8,7.0))
cam=bpy.context.object
point_at(cam,(0,0,.85))
cam.data.type='ORTHO'
cam.data.ortho_scale=9.15
scene.camera=cam
bpy.ops.render.render(write_still=True)
