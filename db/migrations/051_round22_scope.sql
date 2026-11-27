-- Round 22 (test report, finding 4): the mashgiach role joins the roles that are limited to their groups by default.
-- Every user saved without an explicit choice keeps exactly what he sees today: the default of his role until now.
UPDATE users SET scope_all = (role NOT IN ('rav_kita', 'registrar')) WHERE scope_all IS NULL;
