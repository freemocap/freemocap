"""Numeric expectations for the real-data pipeline tests.

Every "assumption number" the end-to-end pipeline tests assert against lives here as a
top-level constant, so it can be audited and tweaked in one place instead of hunted
through test bodies.

These are physical/anatomical invariants — a charuco solve is sub-pixel, a femur is not
two metres long, a body's centre of mass stays above the floor — NOT config-file values.
Editing a YAML does not change these. Each constant's comment records the value actually
measured on ``freemocap_test_data`` so the margin is visible at a glance.
"""

# --- calibration solve quality -----------------------------------------------------
# Measured over six seeds: reprojection_error_px = 0.28 to 0.30, used = 1905 to 1930 corner detections, rejected = 215 to 240.
MAX_REPROJECTION_ERROR_PX = 1.0
MIN_OBSERVATIONS_USED = 1500
MAX_REJECTED_OBSERVATION_FRACTION = 0.2

# --- centre of mass sanity ----------------------------------------------------------
# Measured: total CoM z in [1495, 2397] mm.
COM_Z_MIN_MM = 500.0
COM_Z_MAX_MM = 3000.0

# --- segment lengths (median mm; measured value in each comment) --------------------
FEMUR_LENGTH_MM_RANGE = (250.0, 550.0)       # ~391
SHANK_LENGTH_MM_RANGE = (250.0, 500.0)       # ~375
UPPER_ARM_LENGTH_MM_RANGE = (200.0, 400.0)   # ~288
FOREARM_LENGTH_MM_RANGE = (150.0, 350.0)     # ~248
# left/right bones should agree within this relative fraction (measured < 2.5%).
BILATERAL_LENGTH_TOLERANCE = 0.05

# --- fitted subject scale (stature) -------------------------------------------------
PLAUSIBLE_BODY_HEIGHT_MM_RANGE = (1400.0, 2100.0)
