export type Sample = {
  /** Opens it from a link: ?sample=<id> */
  readonly id: string;
  readonly title: string;
  readonly file: string;
  readonly points: number;
  readonly bytes: number;
  readonly source: string;
};

export const SAMPLES: readonly Sample[] = [
  {
    id: "manhattan",
    title: "Manhattan, Flatiron District",
    file: "manhattan-flatiron.laz",
    points: 2_401_811,
    bytes: 13_468_935,
    source: "USGS 3DEP, 2013-2014",
  },
  {
    id: "canyon",
    title: "Grand Canyon, South Rim",
    file: "grand-canyon-south-rim.laz",
    points: 2_378_611,
    bytes: 12_012_436,
    source: "USGS 3DEP, 2019",
  },
  {
    id: "rainforest",
    title: "Hoh Rainforest, Washington",
    file: "olympic-hoh-rainforest.laz",
    points: 1_485_367,
    bytes: 10_011_314,
    source: "USGS 3DEP, 2013",
  },
  {
    id: "landslide",
    title: "Mud Creek landslide, Big Sur",
    file: "big-sur-mud-creek-2018.laz",
    points: 1_740_029,
    bytes: 8_363_968,
    source: "USGS 3DEP, 2018",
  },
  {
    id: "autzen",
    title: "Autzen Stadium park, Oregon",
    file: "autzen_trim.las",
    points: 110_000,
    bytes: 3_742_038,
    source: "PDAL test data",
  },
];

type Place = {
  readonly name: string;
  /** In the country's own map coordinates. */ readonly at: readonly [
    x: number,
    y: number,
    z: number,
  ];
  /** From how far it is shown, in metres. */ readonly from: number;
};
export type CountrySample = {
  /** Opens it from a link: ?country=<id> */
  readonly id: string;
  readonly title: string;
  readonly points: number;
  readonly files: number;
  readonly source: string;
  readonly sourceLink: string;
  /** The terms of use, where the licence asks for a link to them. */
  readonly terms?: string;
  readonly places: readonly Place[];
};

/** Read from where they are published, as one looks around. */
export const COUNTRIES: readonly CountrySample[] = [
  {
    id: "netherlands",
    title: "The Netherlands",
    points: 947_364_043_509,
    files: 1381,
    source: "AHN4, 2020-2022, from AWS Open Data",
    sourceLink: "https://registry.opendata.aws/open-lidar-data/",
    places: [
      { name: "Amsterdam", at: [121_846, 487_900, 5], from: 900 },
      { name: "Rotterdam", at: [93_057, 436_250, 20], from: 1200 },
      { name: "Utrecht", at: [136_784, 455_860, 20], from: 450 },
      { name: "Maastricht", at: [176_220, 317_695, 55], from: 600 },
      { name: "Kinderdijk", at: [103_452, 433_039, 5], from: 900 },
      { name: "Naarden", at: [139_671, 478_637, 2], from: 1600 },
      { name: "Bourtange", at: [276_137, 559_254, 3], from: 900 },
    ],
  },
  {
    id: "denmark",
    title: "Denmark",
    points: 872_886_378_548,
    files: 49_910,
    // The words that the licence asks for, in Danish.
    source:
      "Indeholder data fra Styrelsen for Dataforsyning og Infrastruktur, Danmarks Højdemodel, Punktsky, 2018-2022, from AWS Open Data",
    sourceLink: "https://registry.opendata.aws/open-lidar-data/",
    terms:
      "https://open-lidar-data.s3.eu-central-1.amazonaws.com/data/DK/SDFI/DHM_2018-2022/license/Vilk%C3%A5r%20for%20brug%20af%20frie%20geografiske%20data.pdf",
    places: [
      { name: "Copenhagen", at: [725_719, 6_176_287, 5], from: 900 },
      { name: "Kronborg", at: [725_569, 6_216_336, 8], from: 500 },
      { name: "Great Belt Bridge", at: [629_029, 6_134_801, 60], from: 1800 },
      { name: "Møns Klint", at: [726_911, 6_096_759, 60], from: 900 },
      { name: "Råbjerg Mile", at: [583_905, 6_391_038, 20], from: 1500 },
      { name: "Grenen, Skagen", at: [597_862, 6_401_397, 3], from: 1200 },
      { name: "Egeskov", at: [594_892, 6_115_390, 15], from: 500 },
    ],
  },
  {
    id: "switzerland",
    title: "Switzerland",
    points: 716_172_911_072,
    files: 36_659,
    source:
      "swissSURFACE3D, edition of 2022, Federal Office of Topography swisstopo, from AWS Open Data",
    sourceLink: "https://registry.opendata.aws/open-lidar-data/",
    terms:
      "https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices",
    places: [
      { name: "Matterhorn", at: [2_617_049, 1_091_670, 4_300], from: 2500 },
      { name: "Zurich", at: [2_683_488, 1_247_161, 410], from: 900 },
      { name: "Jungfraujoch", at: [2_641_920, 1_155_269, 3_460], from: 1500 },
      { name: "Chillon", at: [2_560_700, 1_140_445, 375], from: 500 },
      {
        name: "Aletsch Glacier",
        at: [2_645_012, 1_150_055, 2_750],
        from: 4000,
      },
      { name: "Lucerne", at: [2_666_018, 1_211_551, 435], from: 700 },
      { name: "Geneva", at: [2_500_986, 1_118_139, 372], from: 1200 },
    ],
  },
];

/** Downloads a sample, reporting how much of it has arrived (0 to 1). */
export async function downloadSample(
  sample: Sample,
  signal: AbortSignal,
  onProgress: (fraction: number) => void,
): Promise<File> {
  const response = await fetch(
    `${import.meta.env.BASE_URL}samples/${sample.file}`,
    { signal },
  );
  if (!response.ok || !response.body)
    throw new Error(`The sample could not be downloaded (${response.status}).`);
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let received = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    received += value.byteLength;
    onProgress(Math.min(1, received / sample.bytes));
  }
  return new File(parts, sample.file, { lastModified: 0 });
}
