/**
 * `machine disk-limits`'s usage text — a leaf the manifest and the command both import, so the barrel stays
 * metadata-only and the line `--help` prints is the one the manifest declares.
 */

/** The one-line usage the manifest declares. */
export const MACHINE_DISK_LIMITS_USAGE_LINE =
  "usage: slopweaver machine disk-limits [set --hold-gb <n> --reclaim-gb <n> | clear] [--home <dir>] [--json]";

/** What `machine disk-limits --help` prints. */
export const MACHINE_DISK_LIMITS_USAGE =
  `${MACHINE_DISK_LIMITS_USAGE_LINE}\n` +
  "\n" +
  "The two disk limits the fleet judges the state home's volume by, in df-available GB: the seat HOLD, under\n" +
  "which discretionary seating stops, and the RECLAIM floor, under which the worktree prune starts by itself.\n" +
  "Both are calculated from the volume's size on every reading — the hold the smaller of 8% of the volume and a\n" +
  "seat tree each for the boots burst and the next, the reclaim floor 15% of the volume — so a new machine gets\n" +
  "its own without anyone being asked.\n" +
  "\n" +
  "  (no subcommand)  print both limits, the arithmetic behind each, and where they came from\n" +
  "  set              record the owner's own two numbers for THIS volume; the reclaim floor must be at least\n" +
  "                   the hold. A setting read on a volume of another size (a state home carried to a new Mac)\n" +
  "                   is kept, reported and not applied\n" +
  "  clear            remove the setting, so both limits are calculated again; exit 3 when there was none\n" +
  "\n" +
  "  --hold-gb <n>     the seat hold, a positive whole number of GB (set only)\n" +
  "  --reclaim-gb <n>  the reclaim floor, a positive whole number of GB (set only)\n" +
  "  --home <dir>      the state home whose volume and setting to read\n" +
  "  --json            one JSON document: the limits in force, their source and the setting's standing\n" +
  "\n" +
  "example: slopweaver machine disk-limits set --hold-gb 40 --reclaim-gb 80";
