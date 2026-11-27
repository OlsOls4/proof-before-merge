import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeGitHubChecks } from './normalize-github-checks.mjs';

const commit = 'a'.repeat(40);
const plan = {schemaVersion:1,toolchain:'linux-node24-plan1',checks:[
  {id:'unit',name:'Unit',appId:42},{id:'browser',name:'Browser',appId:42},
]};
const suite = {id:500,head_sha:commit,app:{id:42}};
const normalize = (plan, sha, pages) => normalizeGitHubChecks(plan, sha, suite, pages);
const run = (id,name,conclusion='success',overrides={}) => ({
  id,name,head_sha:commit,app:{id:42},check_suite:{id:500},status:'completed',conclusion,...overrides,
});
const page = (check_runs,total_count=check_runs.length) => ({total_count,check_runs});

test('all returned checks green can still leave independently planned browser missing',()=>{
  const result=normalize(plan,commit,[page([run(1,'Unit'),run(2,'Unplanned')])]);
  assert.deepEqual(result.planned,['unit','browser']);
  assert.deepEqual(result.results,[{id:'unit',status:'passed'}]);
  assert.deepEqual(Object.keys(result),['schemaVersion','commit','toolchain','planned','results']);
});
test('interrupted and pending runs never pass',()=>{
  assert.deepEqual(normalize(plan,commit,[page([
    run(1,'Unit','cancelled'),run(2,'Browser',null,{status:'queued'}),
  ])]).results,[{id:'unit',status:'skipped'}]);
});
test('collects complete pages in planned order and preserves failures',()=>{
  assert.deepEqual(normalize(plan,commit,[page([run(2,'Browser','failure')],2),page([run(1,'Unit')],2)]).results,
    [{id:'unit',status:'passed'},{id:'browser',status:'failed'}]);
});
test('rejects a report with wrong head even on an unrelated check',()=>{
  assert.throws(()=>normalize(plan,commit,[page([run(1,'Unrelated','success',{head_sha:'b'.repeat(40)})])]),/different revision/);
});
test('rejects pagination gaps, inconsistent totals and duplicate runs',()=>{
  assert.throws(()=>normalize(plan,commit,[page([run(1,'Unit')],2)]),/incomplete/);
  assert.throws(()=>normalize(plan,commit,[page([],0),page([run(1,'Unit')],1)]),/listing changed/);
  assert.throws(()=>normalize(plan,commit,[page([run(1,'Unit')],2),page([run(1,'Unit')],2)]),/Duplicated/);
});
test('does not choose between repeated matching check runs',()=>{
  assert.throws(()=>normalize(plan,commit,[page([run(1,'Unit'),run(2,'Unit')])]),/Multiple run records/);
});
test('rejects duplicate plan binding, unknown state, and unknown conclusion',()=>{
  assert.throws(()=>normalize({...plan,checks:[...plan.checks,{id:'other',name:'Unit',appId:42}]},commit,[page([])]),/same GitHub app/);
  assert.throws(()=>normalize(plan,commit,[page([run(1,'Unit','success',{status:'invented'})])]),/Unknown GitHub check state/);
  assert.throws(()=>normalize(plan,commit,[page([run(1,'Unit','invented')])]),/Unknown GitHub check conclusion/);
});

test('rejects multi-app plans and a wrong provider even when records do not collide',()=>{
  assert.throws(()=>normalize({...plan,checks:[plan.checks[0],{...plan.checks[1],appId:99}]},commit,[page([])]),/one GitHub App/);
  assert.throws(()=>normalize(plan,commit,[page([run(1,'Unit','success',{app:{id:99}})])]),/different revision, suite or app/);
});
test('rejects disjoint pages from different suites on the same commit',()=>{
  assert.throws(()=>normalize(plan,commit,[page([run(1,'Unit')],2),page([run(2,'Browser','success',{check_suite:{id:700}})],2)]),/different revision, suite or app/);
});
test('empty observations still require matching suite metadata',()=>{
  assert.throws(()=>normalizeGitHubChecks(plan,commit,{...suite,app:{id:99}},[page([])]),/Check suite does not match/);
  assert.throws(()=>normalizeGitHubChecks(plan,commit,{...suite,head_sha:'b'.repeat(40)},[page([])]),/Check suite does not match/);
  assert.deepEqual(normalize(plan,commit,[page([])]).results,[]);
});
test('normalizes check binding order and distinguishes silently rebound check names',()=>{
  const f=normalize(plan,commit,[page([])]).toolchain;
  assert.equal(normalize({...plan,checks:[...plan.checks].reverse()},commit,[page([])]).toolchain,f);
  assert.notEqual(normalize({...plan,checks:[{...plan.checks[0],name:'Other unit'},plan.checks[1]]},commit,[page([])]).toolchain,f);
  assert.throws(()=>normalize({...plan,toolchain:'unknown'},commit,[page([])]),/known toolchain/);
});
