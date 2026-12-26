/**
 * excelReader.js
 * Reads Excel files in the browser using SheetJS.
 * Finds the "SAN PHAM" column across all sheets and returns raw rows.
 * If a row has an "aicake-..." code in the "MA SAN PHAM" column, that code is used
 * instead of the product name.
 */

import * as XLSX from 'xlsx'
import { normalize, isProductCode } from './productParser.js'

// Accepted column header variants — stored uppercase + NFC so they match normalize() output
const RAW_COLUMN_VARIANTS = [
  'SảN PHẩM',   // SẢN PHẨM
  'SAN PHAM',
  'SANPHAM',
  'SảN PHầM',   // SẢN PHẦM (typo)
  'SAN PHẩM',        // SAN PHẨM
]
// Apply same normalize() so comparison is always apples-to-apples
const COLUMN_VARIANTS = new Set(RAW_COLUMN_VARIANTS.map(v => v.normalize('NFC').toUpperCase()))

/**
 * Check if a header cell value matches the SAN PHAM column.
 * Uses the same normalize() as the product parser to guarantee consistent comparison.
 */
function isProductColumn(headerValue) {
  if (headerValue == null) return false
  const norm = normalize(String(headerValue))
  return COLUMN_VARIANTS.has(norm)
}

const CODE_COLUMN = 'MÃ SẢN PHẨM'.normalize('NFC')
const QUANTITY_COLUMN = 'SỐ LƯỢNG'.normalize('NFC')

/**
 * Read a browser File object as an ArrayBuffer.
 */
function readFileAsArrayBuffer(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = (e) => resolve(e.target.result)
    reader.onerror = () => reject(new Error('Không thể đọc file: ' + file.name))
    reader.readAsArrayBuffer(file)
  })
}

/**
 * Find the "SAN PHAM", "MA SAN PHAM" and "SO LUONG" columns in a sheet (-1 = not present).
 * Scans the first 10 rows in case there are metadata rows above headers.
 */
function findColumns(sheet) {
  const range = XLSX.utils.decode_range(sheet['!ref'] || 'A1')

  for (let r = range.s.r; r <= Math.min(range.s.r + 9, range.e.r); r++) {
    let nameCol = -1
    let codeCol = -1
    let quantityCol = -1

    for (let c = range.s.c; c <= range.e.c; c++) {
      const value = cellValue(sheet, r, c)
      if (value == null) continue
      const header = normalize(value)
      if (nameCol < 0 && isProductColumn(value)) nameCol = c
      else if (codeCol < 0 && header === CODE_COLUMN) codeCol = c
      else if (quantityCol < 0 && header === QUANTITY_COLUMN) quantityCol = c
    }

    if (nameCol >= 0 || codeCol >= 0) {
      return { nameCol, codeCol, quantityCol, headerRow: r }
    }
  }

  return null
}

function cellValue(sheet, r, c) {
  if (c < 0) return null
  return sheet[XLSX.utils.encode_cell({ r, c })]?.v ?? null
}

/**
 * Quantity of a row; missing or invalid values count as 1.
 */
function toQuantity(value) {
  const n = Number(value)
  return Number.isInteger(n) && n > 0 ? n : 1
}

/**
 * Read a single Excel file and return all raw product rows.
 *
 * @param {File} file
 * @returns {Promise<{ rows: RawRow[], warnings: FileWarning[] }>}
 */
export async function readExcelFile(file) {
  const rows = []
  const warnings = []

  let workbook
  try {
    const arrayBuffer = await readFileAsArrayBuffer(file)
    workbook = XLSX.read(arrayBuffer, { type: 'array' })
  } catch (err) {
    warnings.push({ fileName: file.name, message: 'Lỗi đọc file: ' + err.message })
    return { rows, warnings }
  }

  let sheetsWithColumn = 0

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName]
    if (!sheet || !sheet['!ref']) continue

    const found = findColumns(sheet)
    if (!found) continue

    const { nameCol, codeCol, quantityCol, headerRow } = found
    let sheetUsable = nameCol >= 0
    const range = XLSX.utils.decode_range(sheet['!ref'])

    for (let r = headerRow + 1; r <= range.e.r; r++) {
      const base = { fileName: file.name, sheetName, rowIndex: r + 1 }

      // Có mã aicake → dùng mã này, bỏ qua tên sản phẩm
      const code = cellValue(sheet, r, codeCol)
      if (code != null && isProductCode(code)) {
        sheetUsable = true
        rows.push({
          ...base,
          rawValue: String(code),
          isCode: true,
          quantity: toQuantity(cellValue(sheet, r, quantityCol)),
        })
        continue
      }

      // Không có mã aicake → đếm theo tên sản phẩm như cũ
      const name = cellValue(sheet, r, nameCol)
      if (name == null || String(name).trim() === '') continue

      rows.push({ ...base, rawValue: String(name), isCode: false })
    }

    if (sheetUsable) sheetsWithColumn++
  }

  if (sheetsWithColumn === 0) {
    warnings.push({
      fileName: file.name,
      message: 'Không tìm thấy cột "SẢN PHẨM" trong bất kỳ sheet nào',
    })
  }

  return { rows, warnings }
}

/**
 * Process multiple files sequentially with progress callback.
 *
 * @param {File[]} files
 * @param {function} onProgress - called with (current, total) after each file
 * @returns {Promise<{ rows: RawRow[], warnings: FileWarning[] }>}
 */
export async function readExcelFiles(files, onProgress) {
  const allRows = []
  const allWarnings = []

  for (let i = 0; i < files.length; i++) {
    onProgress?.(i + 1, files.length)
    await new Promise(r => setTimeout(r, 0))

    const { rows, warnings } = await readExcelFile(files[i])
    allRows.push(...rows)
    allWarnings.push(...warnings)
  }

  return { rows: allRows, warnings: allWarnings }
}
