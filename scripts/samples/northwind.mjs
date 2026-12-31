// Makes src/server/samples/northwind/data.json, the Northwind sample graph's rows, from Microsoft's original Northwind
// script, instnwnd.sql in microsoft/sql-server-samples (samples/databases/northwind-pubs), which is MIT-licensed. Its
// licence goes beside the data, as LICENSE (#76). Run it again only to take a newer copy of the script:
//
//   curl -fsSLo /tmp/instnwnd.sql https://raw.githubusercontent.com/microsoft/sql-server-samples/<commit>/samples/databases/northwind-pubs/instnwnd.sql
//   node scripts/samples/northwind.mjs /tmp/instnwnd.sql
//
// It reads the script's INSERTs alone: no SQL is run. Pictures and photos (0x… binaries) are left out, as are the
// territories and regions, which the sample doesn't draw.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const [file] = process.argv.slice(2)
if (!file) {
  console.error('usage: node scripts/samples/northwind.mjs <instnwnd.sql>')
  process.exit(2)
}
const sql = readFileSync(file, 'utf8')
if (sql.includes('�')) throw new Error(`${file} isn't UTF-8`)

// The columns of the two tables whose INSERTs name none, in the order of their CREATE TABLE.
const COLUMNS = {
  Customers: ['CustomerID', 'CompanyName', 'ContactName', 'ContactTitle', 'Address', 'City', 'Region', 'PostalCode', 'Country', 'Phone', 'Fax'],
  'Order Details': ['OrderID', 'ProductID', 'UnitPrice', 'Quantity', 'Discount'],
}

/** Every INSERT's table and row, its values read as T-SQL literals: numbers, 'strings' and N'strings', NULL, 0x binaries. */
function* inserts(text) {
  const head = /INSERT\s+(?:INTO\s+)?"([A-Za-z ]+)"\s*(?:\(([^)]*)\))?\s*VALUES\s*\(/g
  for (let m; (m = head.exec(text)); ) {
    const table = m[1]
    const columns = m[2] ? m[2].split(',').map(c => c.trim().replace(/^"|"$/g, '')) : COLUMNS[table]
    const values = []
    let at = head.lastIndex
    for (;;) {
      while (/\s/.test(text[at])) at++
      if (text[at] === 'N' && text[at + 1] === "'") at++
      if (text[at] === "'") {
        let s = ''
        for (at++; ; at++) {
          if (text[at] === "'" && text[at + 1] === "'") (s += "'"), at++
          else if (text[at] === "'") break
          else s += text[at]
        }
        at++
        values.push(s)
      } else {
        const token = /^[^,)]+/.exec(text.slice(at))[0].trim()
        at += /^[^,)]+/.exec(text.slice(at))[0].length
        values.push(token === 'NULL' ? null : token.startsWith('0x') ? undefined : Number(token))
      }
      while (/\s/.test(text[at])) at++
      if (text[at] === ',') { at++; continue }
      if (text[at] === ')') break
      throw new Error(`can't read ${table}'s row near ${text.slice(at, at + 40)}`)
    }
    head.lastIndex = at + 1
    if (!columns || columns.length !== values.length) throw new Error(`${table}: ${values.length} values for ${columns?.length} columns`)
    yield { table, row: Object.fromEntries(columns.map((c, i) => [c, values[i]])) }
  }
}

const rows = {}
for (const { table, row } of inserts(sql)) (rows[table] ??= []).push(row)

/** A US date, 7/4/1996, as ISO 8601, 1996-07-04; null stays null. */
const iso = d => {
  if (d === null) return null
  const [m, day, y] = d.split('/').map(Number)
  return `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}
const text = v => (v === null || v === undefined ? null : String(v))

const data = {
  categories: rows.Categories.map(c => ({ categoryId: c.CategoryID, name: c.CategoryName, description: c.Description })),
  suppliers: rows.Suppliers.map(s => ({
    supplierId: s.SupplierID, companyName: s.CompanyName, contactName: s.ContactName, city: s.City, country: s.Country, phone: s.Phone,
  })),
  products: rows.Products.map(p => ({
    productId: p.ProductID, name: p.ProductName, supplierId: p.SupplierID, categoryId: p.CategoryID, quantityPerUnit: p.QuantityPerUnit,
    unitPrice: p.UnitPrice, unitsInStock: p.UnitsInStock, discontinued: p.Discontinued === 1,
  })),
  customers: rows.Customers.map(c => ({
    customerId: c.CustomerID, companyName: c.CompanyName, contactName: c.ContactName, city: c.City, country: c.Country, phone: c.Phone,
  })),
  employees: rows.Employees.map(e => ({
    employeeId: e.EmployeeID, firstName: e.FirstName, lastName: e.LastName, title: e.Title, birthDate: iso(e.BirthDate),
    hireDate: iso(e.HireDate), city: e.City, country: e.Country, reportsTo: e.ReportsTo,
  })),
  shippers: rows.Shippers.map(s => ({ shipperId: s.ShipperID, companyName: s.CompanyName, phone: s.Phone })),
  // Each order with its lines: load.cypher makes an order and what it ordered in one go, as a SQLite graph has no index
  // to find an order by its id again quickly.
  orders: rows.Orders.map(o => ({
    orderId: o.OrderID, customerId: text(o.CustomerID), employeeId: o.EmployeeID, shipperId: o.ShipVia, orderDate: iso(o.OrderDate),
    requiredDate: iso(o.RequiredDate), shippedDate: iso(o.ShippedDate), freight: o.Freight, shipCity: o.ShipCity, shipCountry: o.ShipCountry,
    lines: rows['Order Details'].filter(d => d.OrderID === o.OrderID)
      .map(d => ({ productId: d.ProductID, unitPrice: d.UnitPrice, quantity: d.Quantity, discount: d.Discount })),
  })),
}

const out = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'server', 'samples', 'northwind', 'data.json')
writeFileSync(out, `${JSON.stringify(data, null, 0)}\n`)
console.log(Object.entries(data).map(([k, v]) => `${k} ${v.length}`).join(', '), `lines ${data.orders.reduce((n, o) => n + o.lines.length, 0)}`, `→ ${out}`)
