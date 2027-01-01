# Markers for the phone app

The phone app shows an asset label next to a printed marker. It uses the ArUco dictionary `ARUCO_MIP_36h12`.

Alignment has been checked only with generated pictures of a marker, never with a real phone camera.

1. Print [40 mm](markers-40mm.html), [60 mm](markers-60mm.html) or [100 mm](markers-100mm.html) at 100 % on matt paper.
   Check the 100 mm line with a ruler. Use 40 mm at arm length or closer, and 100 mm for a machine across an aisle.
2. Glue the marker flat, upright, and with its white border intact. Use each number once per site.
3. In the app, open the marker view and choose the size you printed.
4. Calibrate once per phone: lay the marker flat, hold the phone parallel to it with the lens 30 cm away, and press
   **Measure at 30 cm**. Without this the app estimates the lens from its field of view, and labels may sit beside the marker.
5. Point the camera at the marker and link it to an asset. The link is stored on that phone only.

When the marker is out of sight, the label fades within half a second. The app does not guess where the marker went.

`node packages/edge/markers.mjs` writes the three sheets again.
