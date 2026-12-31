// The Kitchen: a small graph of recipes, made to show what Studio draws. Each statement takes its rows from data.json.
UNWIND $cuisines AS c
CREATE (:Cuisine {name: c.name, region: c.region});

UNWIND $ingredients AS i
CREATE (:Ingredient {name: i.name, kind: i.kind});

UNWIND $chefs AS c
MATCH (cuisine:Cuisine {name: c.cuisine})
CREATE (:Chef {name: c.name, born: date(c.born)})-[:COOKS]->(cuisine);

UNWIND $chefs AS c
MATCH (chef:Chef {name: c.name}), (teacher:Chef {name: c.trainedUnder})
CREATE (chef)-[:TRAINED_UNDER]->(teacher);

// Each recipe with its cuisine, its chef and what it uses, by weight. Its flavour is a vector: sweet, sour, salty,
// bitter and umami, from 0 to 1. Its time to cook is a duration.
UNWIND $recipes AS r
MATCH (cuisine:Cuisine {name: r.cuisine}), (chef:Chef {name: r.chef})
CREATE (chef)-[:CREATED]->(recipe:Recipe {name: r.name, published: date(r.published), cookTime: duration({minutes: r.minutes}), serves: r.serves, flavour: r.flavour})-[:FROM]->(cuisine)
WITH recipe, r
UNWIND r.uses AS u
MATCH (ingredient:Ingredient {name: u.ingredient})
CREATE (recipe)-[:USES {grams: u.grams}]->(ingredient);

UNWIND $pairs AS p
MATCH (a:Ingredient {name: p.a}), (b:Ingredient {name: p.b})
CREATE (a)-[:PAIRS_WITH]->(b);
