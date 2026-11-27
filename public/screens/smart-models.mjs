// דגמים נפוצים, להשלמה אוטומטית בשדה "דגם" במעקב המכשירים. אפשר להקליד כל דגם אחר;
// דגם שהוזן פעם אחת מופיע מאז ברשימה, ואפשר להוסיף דגמים גם בניהול ← רשימות.
const series = (prefix, list) => list.map(x => `${prefix} ${x}`);

export const COMMON_MODELS = {
  Apple: [
    ...series('iPhone', ['SE (דור 2)', 'SE (דור 3)', '7', '7 Plus', '8', '8 Plus', 'X', 'XR', 'XS', 'XS Max',
      '11', '11 Pro', '11 Pro Max', '12 mini', '12', '12 Pro', '12 Pro Max', '13 mini', '13', '13 Pro', '13 Pro Max',
      '14', '14 Plus', '14 Pro', '14 Pro Max', '15', '15 Plus', '15 Pro', '15 Pro Max', '16e', '16', '16 Plus', '16 Pro', '16 Pro Max',
      '17', '17 Air', '17 Pro', '17 Pro Max']),
    'iPad', 'iPad mini', 'iPad Air', 'iPad Pro', 'iPod touch', 'Apple Watch',
  ],
  Samsung: [
    ...series('Galaxy', ['S10', 'S10e', 'S20', 'S20 FE', 'S21', 'S21 FE', 'S21 Ultra', 'S22', 'S22+', 'S22 Ultra', 'S23', 'S23 FE', 'S23+', 'S23 Ultra',
      'S24', 'S24 FE', 'S24+', 'S24 Ultra', 'S25', 'S25 FE', 'S25+', 'S25 Edge', 'S25 Ultra',
      'A03', 'A03s', 'A04', 'A04s', 'A05', 'A05s', 'A06', 'A12', 'A13', 'A14', 'A15', 'A16', 'A17', 'A22', 'A23', 'A24', 'A25', 'A26',
      'A32', 'A33', 'A34', 'A35', 'A36', 'A51', 'A52', 'A53', 'A54', 'A55', 'A56', 'A71', 'A72', 'A73',
      'Z Flip 3', 'Z Flip 4', 'Z Flip 5', 'Z Flip 6', 'Z Flip 7', 'Z Fold 3', 'Z Fold 4', 'Z Fold 5', 'Z Fold 6', 'Z Fold 7',
      'Note 10', 'Note 20', 'M12', 'M13', 'M14', 'M15', 'XCover 5', 'XCover 6 Pro', 'Tab A', 'Tab S']),
  ],
  'Google Pixel': series('Pixel', ['3a', '4', '4a', '5', '5a', '6', '6a', '6 Pro', '7', '7a', '7 Pro', '8', '8a', '8 Pro', '9', '9a', '9 Pro', '9 Pro XL', '9 Pro Fold', '10', '10 Pro', '10 Pro XL']),
  Xiaomi: [
    ...series('Redmi', ['9', '9A', '9C', '10', '10A', '10C', '12', '12C', '13', '13C', '14C', 'A1', 'A2', 'A3',
      'Note 9', 'Note 10', 'Note 10 Pro', 'Note 11', 'Note 11 Pro', 'Note 12', 'Note 12 Pro', 'Note 13', 'Note 13 Pro', 'Note 14', 'Note 14 Pro']),
    ...series('Poco', ['M3', 'M4', 'M5', 'M6', 'X3', 'X4', 'X5', 'X6', 'X7', 'F5', 'F6']),
    ...series('Xiaomi', ['11', '11T', '12', '12T', '13', '13T', '14', '14T', '15']),
  ],
  Motorola: series('Moto', ['E', 'E13', 'E14', 'G Play', 'G Power', 'G Stylus', 'G 5G', 'G04', 'G14', 'G24', 'G34', 'G54', 'G84', 'Edge', 'Razr']),
  OnePlus: series('OnePlus', ['Nord N10', 'Nord N20', 'Nord N30', 'Nord N100', 'Nord N200', 'Nord 3', 'Nord 4', '9', '10 Pro', '11', '12', '12R', '13', '13R']),
  Nokia: series('Nokia', ['105', '110', '215 4G', '225 4G', '2660 Flip', '2720 Flip', '2760 Flip', '2780 Flip', '6300 4G', '8000 4G', 'C12', 'G21', 'G42']),
  TCL: series('TCL', ['Flip', 'Flip 2', 'Flip 3', 'Flip Go', 'Classic', '30', '40', '50']),
  Alcatel: series('Alcatel', ['Go Flip 3', 'Go Flip 4', '1', '1B', '1SE']),
  Kyocera: series('Kyocera', ['DuraXV Extreme', 'DuraXV Extreme+', 'DuraXE Epic', 'Cadence']),
  'מכשיר כשר': ['Qin F21 Pro', 'Qin F22', 'Qin F22 Pro', 'Qin 3 Ultra', 'F1 כשר', 'Nokia כשר', 'Samsung כשר', 'Sonim XP3', 'Sonim XP3plus', 'Sunbeam F1', 'Light Phone 2', 'Wisephone'],
  אחר: ['Huawei P30', 'Huawei P40', 'Honor X8', 'Oppo A-series', 'Vivo Y-series', 'Realme C-series', 'Nothing Phone', 'Sony Xperia', 'LG', 'BLU'],
};

export const COMMON_COMPANIES = Object.keys(COMMON_MODELS);

/** הדגמים המוצעים: קודם של החברה שנבחרה, ואחריהם כל השאר */
export function modelSuggestions(company, extra = []) {
  const own = COMMON_MODELS[company] ?? [];
  const rest = Object.entries(COMMON_MODELS).filter(([k]) => k !== company).flatMap(([, list]) => list);
  return [...new Set([...extra, ...own, ...rest])];
}
