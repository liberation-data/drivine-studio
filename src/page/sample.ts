/** The graph a page starts with: a few films and the people who made them. Each statement's nodes are found again by name. */
export const SAMPLE: readonly string[] = [
  `CREATE (:Person {name: 'Keanu Reeves', born: 1964}), (:Person {name: 'Carrie-Anne Moss', born: 1967}),
    (:Person {name: 'Laurence Fishburne', born: 1961}), (:Person {name: 'Hugo Weaving', born: 1960}),
    (:Person {name: 'Lana Wachowski', born: 1965}), (:Person {name: 'Lilly Wachowski', born: 1967}),
    (:Person {name: 'Chad Stahelski', born: 1968}),
    (:Movie {title: 'The Matrix', released: 1999}), (:Movie {title: 'The Matrix Reloaded', released: 2003}),
    (:Movie {title: 'John Wick', released: 2014}), (:Movie {title: 'Cloud Atlas', released: 2012}),
    (:Genre {name: 'Action'}), (:Genre {name: 'Science fiction'})`,
  `UNWIND [['Keanu Reeves', 'The Matrix', 'Neo'], ['Carrie-Anne Moss', 'The Matrix', 'Trinity'], ['Laurence Fishburne', 'The Matrix', 'Morpheus'],
    ['Hugo Weaving', 'The Matrix', 'Agent Smith'], ['Keanu Reeves', 'The Matrix Reloaded', 'Neo'], ['Carrie-Anne Moss', 'The Matrix Reloaded', 'Trinity'],
    ['Laurence Fishburne', 'The Matrix Reloaded', 'Morpheus'], ['Hugo Weaving', 'The Matrix Reloaded', 'Agent Smith'],
    ['Keanu Reeves', 'John Wick', 'John Wick'], ['Laurence Fishburne', 'John Wick', 'The Bowery King'], ['Hugo Weaving', 'Cloud Atlas', 'Old Georgie']] AS row
   MATCH (p:Person {name: row[0]}), (m:Movie {title: row[1]}) CREATE (p)-[:ACTED_IN {role: row[2]}]->(m)`,
  `UNWIND [['Lana Wachowski', 'The Matrix'], ['Lilly Wachowski', 'The Matrix'], ['Lana Wachowski', 'The Matrix Reloaded'], ['Lilly Wachowski', 'The Matrix Reloaded'],
    ['Lana Wachowski', 'Cloud Atlas'], ['Lilly Wachowski', 'Cloud Atlas'], ['Chad Stahelski', 'John Wick']] AS row
   MATCH (p:Person {name: row[0]}), (m:Movie {title: row[1]}) CREATE (p)-[:DIRECTED]->(m)`,
  `UNWIND [['The Matrix', 'Science fiction'], ['The Matrix', 'Action'], ['The Matrix Reloaded', 'Science fiction'], ['John Wick', 'Action'], ['Cloud Atlas', 'Science fiction']] AS row
   MATCH (m:Movie {title: row[0]}), (g:Genre {name: row[1]}) CREATE (m)-[:IN_GENRE]->(g)`,
]
