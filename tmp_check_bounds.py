import bpy, math
from mathutils import Vector, Matrix
from bpy_extras.object_utils import world_to_camera_view

bpy.ops.wm.open_mainfile(filepath=r"C:\Users\hp\Downloads\pineapple_farm_finished.blend")
scene=bpy.context.scene
cam=scene.camera
verts=[]
for obj in scene.objects:
    if obj.type != 'MESH': continue
    for v in obj.data.vertices:
        verts.append(obj.matrix_world @ v.co)
for ang in (0, -0.035, 0.035):
    rot=Matrix.Rotation(ang,4,'Z')
    pts=[rot @ v for v in verts]
    uv=[world_to_camera_view(scene,cam,p) for p in pts]
    print('angle',ang,'u',min(p.x for p in uv),max(p.x for p in uv),'v',min(p.y for p in uv),max(p.y for p in uv),'z',min(p.z for p in uv),max(p.z for p in uv))
