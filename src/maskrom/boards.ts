// What Maskrom can write on each board.
//
// Storage codes are rkdeveloptool's "cs" argument; its usage text in
// main.cpp reads "ChangeStorage: cs [storage: 1=EMMC, 2=SD, 9=SPINOR]".
// eMMC on CM5-IO and TaishanPi 3M and SPI NOR on ROCK 4D are what
// edk2-webflash writes and has used on the boards. The SD card in the board (cs 2) has not been tried
// on RK3576 yet: the write stops before anything is written when the loader
// does not switch to it (sequence.ts reads the storage back).

export type StorageId = 'emmc' | 'sd' | 'spinor';

export interface Storage {
  id: StorageId;
  label: string;
  /** rkdeveloptool "cs" code. */
  code: number;
  /** What a whole Roxora image on this storage means for the board. */
  note: string;
}

export const STORAGES: Record<StorageId, Storage> = {
  emmc: { id: 'emmc', label: 'eMMC', code: 1, note: 'The board boots Roxora from eMMC.' },
  sd: {
    id: 'sd', label: 'SD card in the board', code: 2,
    note: 'Writes the card in the board\'s own slot. Not yet tested on RK3576; nothing is written if the board cannot switch to its card.',
  },
  spinor: { id: 'spinor', label: 'SPI NOR flash', code: 9, note: 'SPI NOR holds a bootloader only, a few MiB.' },
};

export interface MaskromBoard {
  board: string;
  boardName: string;
  soc: string;
  storages: StorageId[];
  /** Where a whole Roxora image goes by default, if anywhere. */
  imageStorage: StorageId | null;
  /** Every storage a whole Roxora image may go to. */
  wholeImage: StorageId[];
  /** Shown when imageStorage is null. */
  imageNote?: string;
  /** Loader sent with "db"; a file in resources/. */
  loader: string;
  /** Size of the board's SPI NOR flash in bytes, where it has one and the size is known. */
  spiFlashSize?: number;
  /** How the board gets into Maskrom mode: a button, or two pads to short. */
  maskromEntry: 'button' | 'pads';
  /** The steps into Maskrom mode, in order. English; messages.ts has the Chinese of every text here. */
  maskromSteps: string[];
  /** Said after the steps, where there is more to know. */
  maskromNote?: string;
  /** Where the pads are: a picture in resources/boards/, for a board with pads. */
  maskromPhoto?: string;
  /** The port the write goes through, for the Destination step; {storages} is filled in. */
  port: string;
  /** The cable and the port, for what to check when no board was found. */
  cable: string;
}

// The ports, cables and steps are those of Maskrom Studio (src/woa/boards.ts
// maskromEntry and its messages), from edk2-rk3576 docs/FLASHING.md.
const BUTTON_STEPS = [
  'Disconnect power from the board.',
  "Hold the Maskrom button and connect the board's USB-C port to this computer.",
  'Release the button after two seconds.',
];
const USB_C_CABLE = "A USB-C cable that carries data, in the board's USB-C port. A cable that only charges does not work.";

export const MASKROM_BOARDS: MaskromBoard[] = [
  {
    board: 'armsom-cm5-io', boardName: 'ArmSoM CM5-IO', soc: 'rk3576',
    storages: ['emmc', 'sd'], imageStorage: 'emmc', wholeImage: ['emmc', 'sd'], loader: 'rk3576_spl_loader.bin',
    maskromEntry: 'button', maskromSteps: BUTTON_STEPS,
    port: "Through the board's USB-C port: {storages}.", cable: USB_C_CABLE,
  },
  {
    board: 'radxa-rock-4d', boardName: 'Radxa ROCK 4D', soc: 'rk3576',
    storages: ['spinor', 'sd'], imageStorage: null, wholeImage: ['sd'], loader: 'rk3576_spl_loader.bin',
    spiFlashSize: 16 * 1024 * 1024,
    imageNote: 'SPI NOR flash is too small for a Roxora image; it takes the bootloader. '
      + 'Choose the SD card in the board for the whole image.',
    // The USB-C port only supplies power (its data pins are not connected);
    // the download port is the upper USB 3.0 port, wired to the SoC's OTG
    // controller.
    maskromEntry: 'button',
    maskromSteps: [
      'Disconnect power from the board.',
      "Connect a USB-A to USB-A cable from the board's upper USB 3.0 port to this computer. The USB-C port only supplies power.",
      'Hold the Maskrom button and plug the power supply into the USB-C port.',
      'Release the button after two seconds.',
    ],
    port: "Through the board's upper USB 3.0 port, with a USB-A to USB-A cable: {storages}.",
    cable: "A USB-A to USB-A cable that carries data, in the board's upper USB 3.0 port. The USB-C port only supplies power.",
  },
  {
    // eMMC only: its BootROM never starts the SD card, so a whole image there would not boot.
    board: 'lckfb-taishanpi-3m', boardName: 'JLCLab TaishanPi 3M', soc: 'rk3576',
    storages: ['emmc'], imageStorage: 'emmc', wholeImage: ['emmc'], loader: 'rk3576_spl_loader.bin',
    maskromEntry: 'pads',
    maskromSteps: [
      'This board has no Maskrom button. Disconnect power from the board.',
      'Connect the USB-C port marked OTG+DP, the middle one, to this computer.',
      'Short the two pads marked MSK, under the RK3576 label, with tweezers as in the picture, and power the board on. Then let go.',
    ],
    maskromNote: 'A board that runs the edk2-rk3576 UEFI firmware gets there without the pads: press F4 during its boot countdown.',
    maskromPhoto: 'tspi3m-maskrom.jpg',
    port: 'Through the USB-C port marked OTG+DP: {storages}.',
    cable: 'A USB-C cable that carries data, in the port marked OTG+DP. A cable that only charges does not work.',
  },
];

export function maskromBoard(board: string): MaskromBoard | undefined {
  return MASKROM_BOARDS.find((b) => b.board === board);
}
