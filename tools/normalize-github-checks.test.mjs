import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeGitHubChecks as normalize } from './normalize-github-checks.mjs';

const commit = 'a'.repeat(40);
const plan = {schemaVersion:1,toolchain:'linux-node24-plan1',checks:[
  {id:'unit',name:'Unit',appId:42},{id:'browser',name:'Browser',appId:42},
]};
const run = (id,name,conclusion='success',overrides={}) => ({
  id,name,head_sha:commit,app:{id:42},status:'completed',conclusion,...overrides,
});
const page = (check_runs,total_count=check_runs.length) => ({total_count,check_runs});

test('all returned checks green can still leave independently planned browser missing',()=>{
  const result=normalize(plan,commit,[page([run(1,'Unit'),run(2,'Browser','success',{app:{id:99}})])]);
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