import bpy

bpy.ops.wm.open_mainfile(filepath=r"C:\Users\hp\Downloads\pineapple_farm_finished.blend")
for name in ("tex_ground.png", "tex_obj.png"):
    image = bpy.data.images.get(name)
    if image:
        image.save_render(r"C:\Users\hp\Downloads\current_" + name)
