-- Plan row dn-names: a product is called what its repo is called. An insight holds its product's name, so a "not useful" of
-- his stays with the renamed product. Data only.

UPDATE factory.insights SET product = CASE product
  WHEN 'Factory' THEN 'software-factory'
  WHEN 'Agent stack' THEN 'agent-stack'
  WHEN 'Iris' THEN 'iris'
  WHEN 'Planning Poker' THEN 'free-planning-poker'
  WHEN 'Native Lab' THEN 'basalt-native-lab'
  WHEN 'Shutterflow' THEN 'shutterflow'
  WHEN 'Home' THEN 'home'
  WHEN 'WalkingPad' THEN 'walkingpad-mac'
  WHEN 'Weatherorb' THEN 'weatherorb'
  WHEN 'Brain' THEN 'brain'
END
WHERE product IN ('Factory', 'Agent stack', 'Iris', 'Planning Poker', 'Native Lab', 'Shutterflow', 'Home', 'WalkingPad', 'Weatherorb', 'Brain');
