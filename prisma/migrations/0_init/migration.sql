CREATE TABLE plans(name text PRIMARY KEY, price int, seats int, projects int, api int, analytics bool);
INSERT INTO plans VALUES ('Free',0,3,2,1000,false),('Starter',499,10,20,10000,false),('Professional',999,50,NULL,100000,true);
CREATE TABLE orgs(id serial PRIMARY KEY, name text NOT NULL, plan text NOT NULL DEFAULT 'Free' REFERENCES plans);
CREATE TABLE users(id serial PRIMARY KEY, org_id int NOT NULL REFERENCES orgs, name text NOT NULL, email text UNIQUE NOT NULL,
 pass text NOT NULL, role text NOT NULL CHECK(role IN('Owner','Admin','Manager','Member')), tv int NOT NULL DEFAULT 0);
CREATE TABLE invites(token text PRIMARY KEY, org_id int NOT NULL REFERENCES orgs, email text UNIQUE NOT NULL, role text NOT NULL);
CREATE TABLE projects(id serial PRIMARY KEY, org_id int NOT NULL REFERENCES orgs, name text NOT NULL, archived bool DEFAULT false);
CREATE TABLE tasks(id serial PRIMARY KEY, org_id int NOT NULL REFERENCES orgs, project_id int NOT NULL REFERENCES projects,
 title text NOT NULL, assignee_id int REFERENCES users ON DELETE SET NULL, status text NOT NULL DEFAULT 'To Do', due date);
CREATE TABLE customers(id serial PRIMARY KEY, org_id int NOT NULL REFERENCES orgs, name text NOT NULL, email text, archived bool DEFAULT false);
CREATE TABLE audit_logs(id serial PRIMARY KEY, org_id int NOT NULL, actor_id int, action text, target text, at timestamptz DEFAULT now());
CREATE TABLE usage(org_id int, month text, calls int, PRIMARY KEY(org_id,month));

ALTER TABLE orgs ADD COLUMN stripe_sub text, ADD COLUMN sub_status text, ADD COLUMN stripe_customer text;
ALTER TABLE projects ADD COLUMN customer_id int REFERENCES customers;
CREATE TABLE resets(token text PRIMARY KEY, user_id int NOT NULL REFERENCES users ON DELETE CASCADE, expires timestamptz NOT NULL);
