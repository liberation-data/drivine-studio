// Northwind, Microsoft's sample trading company, as a graph. Each statement takes its rows from data.json, by name.
UNWIND $categories AS c
CREATE (:Category {categoryId: c.categoryId, name: c.name, description: c.description});

UNWIND $suppliers AS s
CREATE (:Supplier {supplierId: s.supplierId, companyName: s.companyName, contactName: s.contactName, city: s.city, country: s.country, phone: s.phone});

UNWIND $products AS p
CREATE (:Product {productId: p.productId, name: p.name, quantityPerUnit: p.quantityPerUnit, unitPrice: p.unitPrice, unitsInStock: p.unitsInStock, discontinued: p.discontinued});

UNWIND $customers AS c
CREATE (:Customer {customerId: c.customerId, companyName: c.companyName, contactName: c.contactName, city: c.city, country: c.country, phone: c.phone});

UNWIND $employees AS e
CREATE (:Employee {employeeId: e.employeeId, firstName: e.firstName, lastName: e.lastName, title: e.title, birthDate: date(e.birthDate), hireDate: date(e.hireDate), city: e.city, country: e.country});

UNWIND $shippers AS s
CREATE (:Shipper {shipperId: s.shipperId, companyName: s.companyName, phone: s.phone});

UNWIND $products AS p
MATCH (product:Product {productId: p.productId}), (category:Category {categoryId: p.categoryId})
CREATE (product)-[:PART_OF]->(category);

UNWIND $products AS p
MATCH (product:Product {productId: p.productId}), (supplier:Supplier {supplierId: p.supplierId})
CREATE (supplier)-[:SUPPLIES]->(product);

UNWIND $employees AS e
MATCH (employee:Employee {employeeId: e.employeeId}), (boss:Employee {employeeId: e.reportsTo})
CREATE (employee)-[:REPORTS_TO]->(boss);

// Each order made with who bought it, sold it and shipped it, and its lines, so no order is looked up again.
UNWIND $orders AS o
MATCH (customer:Customer {customerId: o.customerId}), (employee:Employee {employeeId: o.employeeId}), (shipper:Shipper {shipperId: o.shipperId})
CREATE (customer)-[:PURCHASED]->(order:Order {orderId: o.orderId, orderDate: date(o.orderDate), requiredDate: date(o.requiredDate), shippedDate: CASE WHEN o.shippedDate IS NULL THEN null ELSE date(o.shippedDate) END, freight: o.freight, shipCity: o.shipCity, shipCountry: o.shipCountry})<-[:SOLD]-(employee),
       (order)-[:SHIPPED_BY]->(shipper)
WITH order, o
UNWIND o.lines AS d
MATCH (product:Product {productId: d.productId})
CREATE (order)-[:ORDERS {unitPrice: d.unitPrice, quantity: d.quantity, discount: d.discount}]->(product);
