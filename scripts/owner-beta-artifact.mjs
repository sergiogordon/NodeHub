import { mkdirSync, copyFileSync, cpSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sealRelease, verifyRelease, readConfig, releaseConfig } from './release-artifact.mjs';

export function sealOwnerBetaArtifact({ root, sha, appBundle, brokerBundle }) {
  mkdirSync(join(root,'worker'), {recursive:true}); mkdirSync(join(root,'broker'), {recursive:true});
  copyFileSync(appBundle, join(root,'worker/cloudflare-worker.js'));
  copyFileSync(brokerBundle, join(root,'broker/owner-beta-api-worker.js'));
  cpSync('dist',join(root,'dist'),{recursive:true});
  cpSync('owner-beta-migrations',join(root,'migrations'),{recursive:true});
  for (const [folder, name] of [['canonical','0028_owner_beta_executor_cutover.sql'],['beta','0027_account_acceptance_action.sql'],['beta','0029_owner_beta_schedules.sql']]) {
    if (!readFileSync('migrations/'+name).equals(readFileSync(join(root,'migrations',folder,name)))) throw Error('OWNER_BETA_MIGRATION_COPY_DRIFT');
  }
  writeFileSync(join(root,'deployment.json'),JSON.stringify(readConfig(),null,2)+'\n');
  copyFileSync('deploy/owner-beta-api.json',join(root,'broker-deployment.json'));
  return sealRelease(root,sha);
}
export function ownerBetaArtifactConfigs({root,sha,digest,allowedIps,activateCron=false,connectBroker=false}) {
  verifyRelease(root,sha,digest);
  if(typeof activateCron!=='boolean'||typeof connectBroker!=='boolean'||activateCron&&!connectBroker)throw Error('OWNER_BETA_CRON_INVALID');
  const app=releaseConfig(JSON.parse(readFileSync(join(root,'deployment.json'))),'beta',sha,{
    NODEHUB_BETA_WORKER_NAME:'nodehub-staging',NODEHUB_BETA_QUEUE_NAME:'nodehub-staging-automation',NODEHUB_BETA_D1_ID:'167f457a-fded-49a3-94ab-2d5b00b95869',NODEHUB_BETA_D1_NAME:'nodehub-staging',NODEHUB_BETA_ALLOWED_IPS:JSON.stringify(allowedIps),
  });
  app.main=resolve(root,'worker/cloudflare-worker.js');app.assets.directory=resolve(root,'dist');
  app.d1_databases[0].migrations_dir=resolve(root,'migrations/beta');
  app.vars.OWNER_BETA_SOURCE_SHA=sha;app.vars.OWNER_BETA_MANIFEST_SHA256=digest;
  const broker=JSON.parse(readFileSync(join(root,'broker-deployment.json')));
  if(broker.name!=='nodehub-owner-beta-api'||broker.workers_dev!==false||broker.preview_urls!==false||broker.routes?.length!==0||broker.triggers?.crons?.length!==0
    ||broker.d1_databases?.length!==2||broker.d1_databases[0].binding!=='CANONICAL_DB'||broker.d1_databases[0].database_id!=='a271f28f-f14a-4ad4-996a-5da42b46418f'
    ||broker.d1_databases[1].binding!=='BETA_PROOF_DB'||broker.d1_databases[1].database_id!=='167f457a-fded-49a3-94ab-2d5b00b95869'
    ||JSON.stringify(broker.services)!==JSON.stringify([{binding:'BETA_CONTEXT',service:'nodehub-staging',entrypoint:'OwnerBetaContext'}])
    ||JSON.stringify(app.services)!==JSON.stringify([{binding:'OWNER_BETA_API',service:'nodehub-owner-beta-api',entrypoint:'OwnerBetaApi'}]))throw Error('OWNER_BETA_CAPABILITY_SCOPE_INVALID');
  broker.main=resolve(root,'broker/owner-beta-api-worker.js');broker.no_bundle=true;
  broker.vars={OWNER_BETA_SOURCE_SHA:sha,OWNER_BETA_MANIFEST_SHA256:digest};
  broker.triggers.crons=activateCron?['*/15 * * * *']:[];
  broker.d1_databases[0].migrations_dir=resolve(root,'migrations/canonical');broker.d1_databases[1].migrations_dir=resolve(root,'migrations/beta');
  if(!connectBroker)app.services=[];
  return {app,broker};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [command,root,sha,...args]=process.argv.slice(2);
  if(command==='seal')console.log(sealOwnerBetaArtifact({root,sha,appBundle:args[0],brokerBundle:args[1]}));
  else if(command==='configs'){
    const [digest,ips]=args;const configs=ownerBetaArtifactConfigs({root,sha,digest,allowedIps:JSON.parse(ips)});
    for(const [name,config]of Object.entries(configs))writeFileSync(join(root,'..','owner-beta-'+name+'-release.json'),JSON.stringify(config,null,2)+'\n');
  }else throw Error('OWNER_BETA_ARTIFACT_COMMAND_INVALID');
}
