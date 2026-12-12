import express from 'express';
import {requireAuth} from '../middleware/auth.middleware.js';
import {opportunityWorkflow as service} from '../services/opportunityWorkflow.service.js';
const router=express.Router();
router.use(requireAuth);
router.use((req,res,next)=>{
  if(!req.user?.id||!req.user?.firm_id)return res.status(403).json({ok:false,error:'Firm access required.'});
  next();
});
const handle=work=>async(req,res)=>{
  try{return res.json({ok:true,...await work(req)});}
  catch(error){
    const status=error.statusCode||503;
    if(status>=500)console.error('[opportunity-workflow]',error.code||'SOURCE_OR_STORAGE_UNAVAILABLE');
    return res.status(status).json({ok:false,error:status>=500?'Opportunity information is unavailable. Check migration status or retry.':error.message});
  }
};
router.get('/options',handle(req=>service.options(req.user)));
router.get('/preview',handle(req=>service.preview(req.user,req.query)));
router.get('/',handle(req=>service.list(req.user)));
router.post('/',handle(req=>service.create(req.user,req.body||{})));
router.get('/:id',handle(req=>service.get(req.user,req.params.id)));
router.put('/:id',handle(req=>service.update(req.user,req.params.id,req.body||{})));
router.post('/:id/tasks',handle(req=>service.createTask(req.user,req.params.id,req.body||{})));
export default router;
